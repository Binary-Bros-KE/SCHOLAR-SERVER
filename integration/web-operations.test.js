import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { createServer } from "node:net";
import { members } from "./member-fixture.js";
test(
  "operational reports and audit exports preserve institution boundaries",
  { timeout: 300000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar Web Admin Test Password!";
    const a = await service.provision({
        schoolName: "Institution A",
        email: "owner-a@admin.test",
        name: "Owner A",
        password,
      }),
      b = await service.provision({
        schoolName: "Institution B",
        email: "owner-b@admin.test",
        name: "Owner B",
        password,
      });
    const socket = createServer();
    await new Promise((r) => socket.listen(0, "127.0.0.1", r));
    const port = socket.address().port;
    await new Promise((r) => socket.close(r));
    const origin = "http://127.0.0.1:" + port;
    const server = createApp({
      service,
      webOnly: true,
      webOrigin: origin,
      authLimit: 200,
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    const base = "http://127.0.0.1:" + server.address().port;
    const publicPost = (path, body) =>
      fetch(base + path, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    async function login(email) {
      const r = await publicPost("/web/auth/login", { email, password });
      assert.equal(r.status, 200);
      const cookie = r.headers.get("set-cookie").split(";")[0],
        session = await (
          await fetch(base + "/web/session", { headers: { Cookie: cookie } })
        ).json();
      return { cookie, csrf: session.csrfToken, session };
    }
    async function api(auth, school, path, options = {}) {
      const q = new URLSearchParams({
        schoolId: school,
        workspace: options.workspace ?? "admin",
        legacy: String(options.legacy ?? true),
        ...(options.query ?? {}),
      });
      return fetch(base + path + "?" + q, {
        method: options.body ? "POST" : "GET",
        headers: {
          Cookie: auth.cookie,
          Origin: origin,
          "Content-Type": "application/json",
          "X-Scholar-CSRF": auth.csrf,
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      });
    }
    const ownerA = await login("owner-a@admin.test"),
      ownerB = await login("owner-b@admin.test");

    const s = a.schoolId;
    const token = (
      await service.login({ email: "owner-a@admin.test", password })
    ).accessToken;
    async function member(email, role) {
      const i = await members(pool).inviteWorkspace(token, s, {
        email,
        assignment: { workspace: "admin", role, scopeIds: [] },
      });
      await members(pool).acceptInvitation({
        invitationToken: i.invitationToken,
        name: role,
        password,
      });
      return login(email);
    }
    const auditor = await member("audit@operations.test", "auditor"),
      registrar = await member("registrar@operations.test", "registrar");
    await pool.query(
      "INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) SELECT $1,'student',gen_random_uuid(),1,jsonb_build_object('firstName','Fixture','lastName',n::text,'active',true,'admissionNumber',n::text) FROM generate_series(1,1500) n",
      [s],
    );
    await pool.query(
      "INSERT INTO audit_events(school_id,event,details) SELECT $1,'fixture.operation',jsonb_build_object('private','DO-NOT-EXPORT') FROM generate_series(1,15000)",
      [s],
    );
    await pool.query(
      "INSERT INTO audit_events(school_id,event) VALUES($1,'FOREIGN-TENANT-SECRET')",
      [b.schoolId],
    );
    await t.test(
      "summary uses exact strings and current tenant authorization",
      async () => {
        const started = performance.now();
        const r = await api(ownerA, s, "/web/operations/report");
        assert.equal(r.status, 200);
        assert.match(r.headers.get("cache-control"), /no-store/);
        assert.equal(r.headers.get("x-content-type-options"), "nosniff");
        assert.match(
          r.headers.get("content-security-policy"),
          /frame-ancestors 'none'/,
        );
        assert.equal(
          (
            await fetch(
              base +
                "/web/operations/report?schoolId=" +
                s +
                "&workspace=admin&legacy=true",
            )
          ).status,
          401,
        );
        assert.equal(
          (
            await fetch(
              base +
                "/web/operations/audit?schoolId=" +
                s +
                "&workspace=admin&legacy=true",
              {
                headers: {
                  Cookie: ownerA.cookie,
                  Origin: "https://foreign.example",
                },
              },
            )
          ).status,
          403,
        );
        const d = await r.json();
        assert.equal(d.students, "1500");
        assert.equal(d.ledger_difference_minor, "0");
        assert.equal(d.outstanding_minor, "0");
        assert.ok(
          performance.now() - started < 5000,
          "summary fixture exceeded five seconds",
        );
        assert.equal(
          (await api(ownerA, b.schoolId, "/web/operations/report")).status,
          403,
        );
        assert.equal(
          (await api(registrar, s, "/web/operations/report", { legacy: false }))
            .status,
          403,
        );
        assert.equal(
          (await api(auditor, s, "/web/operations/report", { legacy: false }))
            .status,
          200,
        );
      },
    );
    const accountant = await member("accountant@operations.test", "accountant");
    await t.test(
      "audit pagination freezes its ceiling, excludes private payloads and rejects malformed cursors",
      async () => {
        const first = await api(ownerA, s, "/web/operations/audit");
        assert.equal(first.status, 200);
        const d = await first.json();
        assert.equal(d.rows.length, 100);
        assert.ok(d.next);
        assert.doesNotMatch(
          JSON.stringify(d),
          /DO-NOT-EXPORT|FOREIGN-TENANT-SECRET/,
        );
        await pool.query(
          "INSERT INTO audit_events(school_id,event) VALUES($1,'AFTER-SNAPSHOT')",
          [s],
        );
        const page = await (
          await api(ownerA, s, "/web/operations/audit", {
            query: { after: d.next, through: d.through },
          })
        ).json();
        assert.equal(page.through, d.through);
        assert.ok(BigInt(page.rows[0].sequence) > BigInt(d.next));
        assert.doesNotMatch(JSON.stringify(page), /AFTER-SNAPSHOT/);
        let batch = d,
          total = 0,
          previous = 0n;
        for (let n = 0; n < 200; n++) {
          for (const row of batch.rows) {
            assert.ok(
              BigInt(row.sequence) > previous,
              "Audit sequence must increase numerically",
            );
            previous = BigInt(row.sequence);
            total++;
          }
          if (!batch.next) break;
          const res = await api(ownerA, s, "/web/operations/audit", {
            query: { after: batch.next, through: d.through },
          });
          assert.equal(res.status, 200);
          batch = await res.json();
        }
        assert.equal(
          batch.next,
          null,
          "Traversal must finish within fixture bound",
        );
        const expected = (
          await pool.query(
            "SELECT count(*)::text AS value FROM audit_events WHERE school_id=$1 AND sequence<=$2",
            [s, d.through],
          )
        ).rows[0].value;
        assert.equal(
          String(total),
          expected,
          "Every event within the ceiling must appear exactly once",
        );
        assert.equal(
          (await api(ownerB, s, "/web/operations/audit")).status,
          403,
        );
        assert.equal(
          (
            await api(ownerA, s, "/web/operations/audit", {
              query: { after: "-1" },
            })
          ).status,
          400,
        );
        assert.equal(
          (
            await api(ownerA, s, "/web/operations/audit", {
              query: { through: "9223372036854775808" },
            })
          ).status,
          400,
        );
      },
    );
    await t.test(
      "audit history refuses update, deletion and truncation",
      async () => {
        for (const sql of [
          "UPDATE audit_events SET event='changed' WHERE school_id=$1",
          "DELETE FROM audit_events WHERE school_id=$1",
        ])
          await assert.rejects(pool.query(sql, [s]), /append-only/);
        await assert.rejects(
          pool.query("TRUNCATE audit_events"),
          /append-only/,
        );
      },
    );
    await t.test(
      "complete database backup and isolated restore",
      { skip: process.env.SCHOLAR_RECOVERY_E2E !== "1" },
      async (t) => {
        const { verifyRecovery } = await import("./recovery-fixture.js");
        await verifyRecovery(t, pool);
      },
    );
  },
);

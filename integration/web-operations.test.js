import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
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
      const i = await service.inviteWorkspace(token, s, {
        email,
        assignment: { workspace: "admin", role, scopeIds: [] },
      });
      await service.acceptInvitation({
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
      "filtered reports scope roles and paginate exact unallocated receipts without private fields",
      async () => {
        await pool.query(
          "INSERT INTO finance_payments(school_id,id,student_id,number,amount_minor,method,reference,paid_on,reason) SELECT $1,gen_random_uuid(),entity_id,'RPT-'||row_number() over(),100,'cash','PRIVATE-'||row_number() over(),'2026-01-15','DO-NOT-EXPORT' FROM sync_records WHERE school_id=$1 AND entity_type='student' LIMIT 51",
          [s],
        );
        await pool.query(
          "UPDATE sync_records SET payload=jsonb_set(payload,'{firstName}',to_jsonb('=SUM(1,2)'::text)) WHERE school_id=$1 AND entity_type='student' AND entity_id=(SELECT student_id FROM finance_payments WHERE school_id=$1 ORDER BY id LIMIT 1)",
          [s],
        );
        const report = async (auth = ownerA, query = {}) => {
          const r = await api(auth, s, "/web/reports", {
            legacy: auth === ownerA,
            query: { kind: "credit", ...query },
          });
          assert.equal(r.status, 200, await r.clone().text());
          return r.json();
        };
        const d = await report();
        assert.equal(d.total, "51");
        assert.equal(d.records.length, 50);
        assert.equal(d.remainingMinor, "5100");
        assert.ok(d.next);
        assert.equal(d.reconciliation.controlDifference, "5100");
        assert.equal(d.reconciliation.ledger_difference, "0");
        assert.doesNotMatch(
          JSON.stringify(d),
          /PRIVATE-|DO-NOT-EXPORT|created_by|actor_id/,
        );
        const next = await report(ownerA, { after: d.next });
        assert.equal(next.records.length, 1);
        assert.equal(next.next, null);
        assert.ok(!d.records.some((x) => x.id === next.records[0].id));
        assert.equal(next.total, "51");
        assert.equal((await report(ownerA, { from: "2026-01-16" })).total, "0");
        assert.equal(
          (await report(ownerA, { from: "2026-01-15", to: "2026-01-15" }))
            .total,
          "51",
        );
        assert.equal((await report(ownerA, { search: "%" })).total, "0");
        assert.deepEqual(
          (await report(accountant)).reports.map((x) => x.id),
          ["debt", "credit"],
        );
        const academicAdmin = await member(
          "academic@operations.test",
          "academic_admin",
        );
        assert.equal(
          (
            await api(academicAdmin, s, "/web/reports", {
              legacy: false,
              query: { kind: "enrollment" },
            })
          ).status,
          200,
        );
        assert.equal(
          (
            await api(academicAdmin, s, "/web/reports", {
              legacy: false,
              query: { kind: "debt" },
            })
          ).status,
          403,
        );
        const academic = await (
          await api(registrar, s, "/web/reports", { legacy: false })
        ).json();
        assert.deepEqual(
          academic.reports.map((x) => x.id),
          ["enrollment"],
        );
        assert.equal(academic.reconciliation, null);
        assert.equal(
          (
            await api(registrar, s, "/web/reports", {
              legacy: false,
              query: { kind: "credit" },
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await api(accountant, s, "/web/reports", {
              legacy: false,
              query: { kind: "enrollment" },
            })
          ).status,
          403,
        );
        assert.equal((await api(ownerB, s, "/web/reports")).status, 403);
        assert.equal(
          (
            await api(auditor, s, "/web/reports", {
              legacy: false,
              workspace: "student",
            })
          ).status,
          403,
        );
        for (const query of [
          { kind: "unknown" },
          { from: "2026-02-30" },
          { from: "2026-12-01", to: "2026-01-01" },
          { after: "bad" },
          { status: "overdue", kind: "credit" },
          { search: "x".repeat(201) },
        ])
          assert.equal(
            (await api(ownerA, s, "/web/reports", { query })).status,
            400,
          );
        const foreign = await (
          await api(ownerB, b.schoolId, "/web/reports", {
            query: { kind: "credit" },
          })
        ).json();
        assert.equal(foreign.total, "0");
      },
    );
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
      "real browser reports, audit download, mobile and revocation",
      { skip: process.env.SCHOLAR_WEB_OPERATIONS_E2E !== "1" },
      async () => {
        const child = spawn(
          process.execPath,
          [
            resolve("../REACT/node_modules/vite/bin/vite.js"),
            "--host",
            "127.0.0.1",
            "--port",
            String(port),
            "--strictPort",
          ],
          {
            cwd: resolve("../REACT"),
            env: { ...process.env, SCHOLAR_API_TARGET: base },
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let output = "";
        child.stdout.on("data", (x) => (output += x));
        child.stderr.on("data", (x) => (output += x));
        cleanup.push(async () => {
          if (child.exitCode === null) {
            child.kill();
            await new Promise((r) => child.once("exit", r));
          }
        });
        for (let i = 0; i < 100; i++) {
          try {
            if ((await fetch(origin)).ok) break;
          } catch {}
          if (child.exitCode !== null || i === 99) throw new Error(output);
          await new Promise((r) => setTimeout(r, 100));
        }
        const { chromium, expect } = await import("@playwright/test");
        const browser = await chromium.launch({
          channel: "msedge",
          headless: true,
        });
        cleanup.push(() => browser.close());
        const p = await browser.newPage({
          viewport: { width: 390, height: 844 },
        });
        await p.goto(origin);
        await p.getByLabel("Email address").fill("audit@operations.test");
        await p.getByLabel("Password", { exact: true }).fill(password);
        await p.getByRole("button", { name: "Sign in", exact: true }).click();
        await p.getByRole("button", { name: "Toggle navigation" }).click();
        await p
          .getByRole("button", { name: "Reports & audit", exact: true })
          .click();
        await expect(
          p.getByRole("heading", { name: "Reports & audit", exact: true }),
        ).toBeVisible();
        await expect(p.getByText("1500", { exact: true })).toBeVisible();
        const download = p.waitForEvent("download");
        await p
          .getByRole("button", { name: "Export this audit page (JSON)" })
          .click();
        const file = await download;
        const { readFile } = await import("node:fs/promises");
        const data = JSON.parse(await readFile(await file.path(), "utf8"));
        assert.equal(data.rows.length, 100);
        assert.doesNotMatch(
          JSON.stringify(data),
          /DO-NOT-EXPORT|FOREIGN-TENANT-SECRET/,
        );
        await p
          .getByRole("button", { name: "Next audit page", exact: true })
          .click();
        await expect(
          p.getByRole("button", { name: "Export this audit page (JSON)" }),
        ).toBeVisible();
        assert.equal(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await p.screenshot({
          path: resolve("dist/ui-review/web-07-operations-mobile.png"),
          fullPage: true,
        });
        await p
          .getByRole("button", { name: "Toggle navigation", exact: true })
          .click();
        await p
          .getByRole("button", {
            name: "Reports & reconciliation",
            exact: true,
          })
          .click();
        const reporting = p.getByRole("region", {
          name: "Institution reports",
          exact: true,
        });
        await reporting
          .getByLabel("Report", { exact: true })
          .selectOption("credit");
        await expect(reporting).toContainText("51 matching records");
        await expect(reporting).toContainText(
          "Reconciliation exceptions require finance review",
        );
        const exported = p.waitForEvent("download");
        await reporting
          .getByRole("button", {
            name: "Export this report page (CSV)",
            exact: true,
          })
          .click();
        const csv = await readFile(await (await exported).path(), "utf8");
        assert.equal(csv.trim().split("\r\n").length, 51);
        assert.doesNotMatch(csv, /DO-NOT-EXPORT|PRIVATE-/);
        assert.ok(csv.includes("\"'=SUM(1,2)"));
        await reporting
          .getByRole("button", { name: "Next report page", exact: true })
          .click();
        await expect(
          reporting
            .getByRole("list", { name: "Report records" })
            .getByRole("listitem"),
        ).toHaveCount(1);
        assert.ok(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await p.screenshot({
          path: resolve("dist/ui-review/web-18-reports-mobile.png"),
          fullPage: true,
          animations: "disabled",
        });
        await p.context().setOffline(true);
        await p.evaluate(() => window.dispatchEvent(new Event("offline")));
        await expect(p.getByRole("alert")).toContainText("Connection lost");
        await expect(reporting).toHaveCount(0);
        await p.context().setOffline(false);
        await p
          .getByRole("main")
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(
          reporting.getByLabel("Report", { exact: true }),
        ).toBeVisible();
        await p
          .getByRole("button", { name: "Toggle navigation", exact: true })
          .click();
        await p
          .getByRole("button", { name: "Reports & audit", exact: true })
          .click();
        await expect(p.getByText("1500", { exact: true })).toBeVisible();
        const id = (
          await pool.query(
            "SELECT id FROM users WHERE email='audit@operations.test'",
          )
        ).rows[0].id;
        await pool.query(
          "DELETE FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='admin'",
          [s, id],
        );
        assert.equal(
          (
            await api(auditor, s, "/web/reports", {
              legacy: false,
              query: { kind: "credit" },
            })
          ).status,
          403,
        );
        assert.equal(
          (await api(auditor, s, "/web/operations/report", { legacy: false }))
            .status,
          403,
        );
        await p
          .getByRole("button", { name: "Refresh reports", exact: true })
          .click();
        await expect(p.getByText("1500", { exact: true })).toHaveCount(0);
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

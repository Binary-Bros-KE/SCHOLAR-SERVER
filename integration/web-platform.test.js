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
import { authorizePlatformFixture } from "./mfa-fixture.js";
test(
  "platform onboarding and lifecycle stay separate from tenant administration",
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
    const adminSocket = createServer();
    await new Promise((r) => adminSocket.listen(0, "127.0.0.1", r));
    const adminPort = adminSocket.address().port;
    await new Promise((r) => adminSocket.close(r));
    const adminOrigin = "http://127.0.0.1:" + adminPort;
    const server = createApp({
      service,
      webOnly: true,
      webOrigin: origin,
      adminOrigin,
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
        headers: {
          Origin: path.startsWith("/admin/") ? adminOrigin : origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    async function login(
      email,
      surface = email.includes("operator@platform.test")
        ? "platform"
        : "tenant",
    ) {
      const prefix = surface === "platform" ? "/admin" : "/web";
      const r = await publicPost(prefix + "/auth/login", { email, password });
      assert.equal(r.status, 200);
      const cookie = r.headers.get("set-cookie").split(";")[0];
      if (surface === "platform")
        await authorizePlatformFixture(service, cookie.split("=")[1], email);
      const session = await (
        await fetch(base + prefix + "/session", {
          headers: {
            Cookie: cookie,
            Origin: surface === "platform" ? adminOrigin : origin,
          },
        })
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
          Origin: path.startsWith("/admin/") ? adminOrigin : origin,
          "Content-Type": "application/json",
          "X-Scholar-CSRF": auth.csrf,
        },
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      });
    }
    const ownerA = await login("owner-a@admin.test"),
      ownerB = await login("owner-b@admin.test");

    const { bootstrapPlatformOperator, revokePlatformOperator } = await import(
      "../src/platform-bootstrap.js"
    );
    const bootstrap = {
      email: "operator@platform.test",
      name: "Platform Operator",
      password,
      reason: "Verified local fixture operator",
    };
    const op = await bootstrapPlatformOperator(pool, bootstrap);
    const operator = await login(bootstrap.email);
    const command = (auth, action, id, input, operationId = randomUUID()) =>
      api(auth, a.schoolId, "/admin/platform/commands", {
        body: { operationId, subjectId: id, action, input },
      });
    const catalog = (auth, section = "institutions", query = {}) =>
      api(auth, a.schoolId, "/admin/platform", {
        query: { section, ...query },
      });
    const ok = async (response) => {
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const freshId = randomUUID();
    let onboarding, joined, platformPage;
    await t.test(
      "platform authority requires explicit bootstrap, never an institution role or bearer token",
      async () => {
        assert.equal(ownerA.session.platformOperator, false);
        assert.equal(operator.session.platformOperator, true);
        assert.equal(operator.session.choices, undefined);
        assert.equal((await catalog(ownerA)).status, 401);
        assert.equal((await catalog(ownerB)).status, 401);
        const tenantOperator = await login(bootstrap.email, "tenant");
        assert.equal((await catalog(tenantOperator)).status, 401);
        assert.equal(
          (
            await publicPost("/admin/auth/login", {
              email: "owner-a@admin.test",
              password,
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await fetch(base + "/admin/session", {
              headers: {
                Cookie: tenantOperator.cookie.replace(
                  "scholar_web=",
                  "scholar_platform=",
                ),
                Origin: adminOrigin,
              },
            })
          ).status,
          401,
        );
        assert.equal(
          (
            await fetch(base + "/web/session", {
              headers: {
                Cookie: operator.cookie.replace(
                  "scholar_platform=",
                  "scholar_web=",
                ),
                Origin: origin,
              },
            })
          ).status,
          401,
        );
        assert.equal(
          (
            await fetch(base + "/admin/platform", {
              headers: { Cookie: operator.cookie, Origin: origin },
            })
          ).status,
          403,
        );
        assert.equal(
          (await api(tenantOperator, a.schoolId, "/web/platform")).status,
          404,
        );
        const combined = tenantOperator.cookie + "; " + operator.cookie;
        assert.equal(
          (
            await fetch(base + "/web/auth/logout", {
              method: "POST",
              headers: {
                Cookie: combined,
                Origin: origin,
                "X-Scholar-CSRF": tenantOperator.csrf,
              },
            })
          ).status,
          204,
        );
        assert.equal(
          (
            await fetch(base + "/admin/session", {
              headers: { Cookie: combined, Origin: adminOrigin },
            })
          ).status,
          200,
        );
        const bearer = (
          await service.login({ email: bootstrap.email, password })
        ).accessToken;
        await assert.rejects(
          service.platformCatalog(bearer),
          (e) => e.code === "UNAUTHORIZED",
        );
        const denied = await fetch(base + "/admin/platform/commands", {
          method: "POST",
          headers: {
            Cookie: operator.cookie,
            Origin: adminOrigin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        });
        assert.equal(denied.status, 403);
        await assert.rejects(
          revokePlatformOperator(pool, {
            email: bootstrap.email,
            reason: "Cannot remove final operator",
          }),
          (e) => e.code === "LAST_PLATFORM_OPERATOR",
        );
        await assert.rejects(
          bootstrapPlatformOperator(pool, {
            email: "owner-a@admin.test",
            name: "Replacement name",
            password: "Incorrect account password!",
            reason: "Identity proof required",
          }),
          (e) => e.code === "INVALID_CREDENTIALS",
        );
        assert.equal((await catalog(ownerA)).status, 401);
      },
    );
    await t.test(
      "approved owner handoffs retain only hashes, return secrets once and bind retries to actor/payload",
      async () => {
        const input = {
          schoolName: "Shared owner institution",
          ownerEmail: "owner-b@admin.test",
          verified: true,
          reason: "Institution and owner authority verified privately",
        };
        assert.equal(
          (
            await command(operator, "onboarding.create", freshId, {
              ...input,
              verified: false,
            })
          ).status,
          400,
        );
        const operationId = randomUUID();
        onboarding = await ok(
          await command(
            operator,
            "onboarding.create",
            freshId,
            input,
            operationId,
          ),
        );
        assert.ok(onboarding.activationToken);
        const replay = await ok(
          await command(
            operator,
            "onboarding.create",
            freshId,
            input,
            operationId,
          ),
        );
        assert.equal(replay.replayed, true);
        assert.equal(replay.activationToken, undefined);
        assert.equal(
          (
            await command(
              operator,
              "onboarding.create",
              freshId,
              { ...input, reason: "Changed request" },
              operationId,
            )
          ).status,
          409,
        );
        assert.equal(
          (await command(operator, "onboarding.create", randomUUID(), input))
            .status,
          409,
        );
        const receipt = (
          await pool.query(
            "SELECT response FROM platform_commands WHERE operation_id=$1",
            [operationId],
          )
        ).rows[0];
        assert.doesNotMatch(
          JSON.stringify(receipt),
          new RegExp(onboarding.activationToken),
        );
        const pending = await ok(await catalog(operator, "onboardings"));
        assert.doesNotMatch(
          JSON.stringify(pending),
          /token_hash|activationToken|password_hash/,
        );
        assert.equal(
          (await pool.query("SELECT count(*) FROM schools")).rows[0].count,
          "2",
        );
      },
    );
    await t.test(
      "single-use owner redemption proves shared identity and creates only scoped institution authority",
      async () => {
        const redeem = {
          activationToken: onboarding.activationToken,
          name: "Do not rename shared owner",
          password,
        };
        assert.equal(
          (
            await publicPost("/web/auth/activate-owner", {
              ...redeem,
              password: "Incorrect account password!",
            })
          ).status,
          401,
        );
        assert.equal(
          (await pool.query("SELECT count(*) FROM schools")).rows[0].count,
          "2",
        );
        const responses = await Promise.all([
          publicPost("/web/auth/activate-owner", redeem),
          publicPost("/web/auth/activate-owner", redeem),
        ]);
        assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
        joined = await responses.find((r) => r.status === 200).json();
        assert.equal(joined.schoolId, onboarding.schoolId);
        const owner = (
          await pool.query(
            "SELECT m.*,u.name FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.school_id=$1",
            [joined.schoolId],
          )
        ).rows[0];
        assert.equal(owner.user_id, b.ownerId);
        assert.equal(owner.name, "Owner B");
        assert.equal(owner.legacy_access, false);
        const second = await login("owner-b@admin.test");
        assert.equal(second.session.choices.length, 2);
        assert.equal(second.session.platformOperator, false);
        {
          // Coverage, plan snapshots, isolation and retry checks.
          const workspace = () =>
            api(second, joined.schoolId, "/web/workspace", { legacy: false });
          assert.equal((await workspace()).status, 423);
          const planId = randomUUID();
          const plan = {
            name: "Institution monthly",
            priceMinor: 125000,
            currency: "KES",
            intervalMonths: 1,
            active: true,
            version: 0,
            reason: "Fixture plan",
          };
          assert.equal(
            (await command(ownerA, "plan.create", planId, plan)).status,
            401,
          );
          await ok(await command(operator, "plan.create", planId, plan));
          assert.equal(
            (
              await command(operator, "plan.create", planId, {
                ...plan,
                priceMinor: -1,
              })
            ).status,
            400,
          );
          const coverage = {
            planId,
            status: "trial",
            startsAt: new Date(Date.now() - 86400000).toISOString(),
            endsAt: new Date(Date.now() + 86400000).toISOString(),
            graceDays: 0,
            version: 0,
            reason: "Approve trial",
          };
          const opId = randomUUID();
          await ok(
            await command(
              operator,
              "subscription.assign",
              joined.schoolId,
              coverage,
              opId,
            ),
          );
          assert.equal(
            (
              await ok(
                await command(
                  operator,
                  "subscription.assign",
                  joined.schoolId,
                  coverage,
                  opId,
                ),
              )
            ).replayed,
            true,
          );
          assert.equal(
            (
              await command(
                operator,
                "subscription.assign",
                joined.schoolId,
                { ...coverage, reason: "Changed" },
                opId,
              )
            ).status,
            409,
          );
          assert.equal((await workspace()).status, 200);
          await ok(
            await command(operator, "plan.update", planId, {
              ...plan,
              version: 1,
              priceMinor: 250000,
            }),
          );
          const snapshot = (
            await ok(await catalog(operator, "subscriptions"))
          ).rows.find((r) => r.id === joined.schoolId);
          assert.equal(snapshot.price_minor, "125000");
          assert.equal(
            (
              await command(operator, "subscription.cancel", joined.schoolId, {
                version: 0,
                reason: "Stale",
              })
            ).status,
            409,
          );
          await ok(
            await command(operator, "subscription.cancel", joined.schoolId, {
              version: 1,
              reason: "Cancel trial",
            }),
          );
          assert.equal((await workspace()).status, 423);
          assert.equal(
            (await api(ownerA, a.schoolId, "/web/workspace")).status,
            200,
          );
          const expired = {
            ...coverage,
            version: 2,
            startsAt: new Date(Date.now() - 3 * 86400000).toISOString(),
            endsAt: new Date(Date.now() - 86400000).toISOString(),
          };
          await ok(
            await command(
              operator,
              "subscription.renew",
              joined.schoolId,
              expired,
            ),
          );
          assert.equal((await workspace()).status, 423);
          await ok(
            await command(operator, "subscription.renew", joined.schoolId, {
              ...expired,
              version: 3,
              graceDays: 2,
            }),
          );
          assert.equal((await workspace()).status, 200);
          await ok(
            await command(operator, "subscription.renew", joined.schoolId, {
              ...coverage,
              version: 4,
              startsAt: new Date(Date.now() + 86400000).toISOString(),
              endsAt: new Date(Date.now() + 2 * 86400000).toISOString(),
            }),
          );
          assert.equal((await workspace()).status, 423);
          await ok(
            await command(operator, "plan.update", planId, {
              ...plan,
              version: 2,
              active: false,
            }),
          );
          assert.equal(
            (
              await command(operator, "subscription.renew", joined.schoolId, {
                ...coverage,
                version: 5,
              })
            ).status,
            409,
          );
          await ok(
            await command(operator, "plan.update", planId, {
              ...plan,
              version: 3,
            }),
          );
          await ok(
            await command(operator, "subscription.renew", joined.schoolId, {
              ...coverage,
              status: "active",
              version: 5,
            }),
          );
          assert.equal((await workspace()).status, 200);
        }
        assert.equal(
          (
            await api(second, joined.schoolId, "/web/workspace", {
              legacy: false,
            })
          ).status,
          200,
        );
        await ok(
          await api(second, joined.schoolId, "/web/academics/commands", {
            legacy: false,
            body: {
              operationId: randomUUID(),
              subjectId: randomUUID(),
              action: "create",
              input: {
                kind: "campus",
                payload: {
                  code: "MAIN",
                  name: "Owner-configured campus",
                  status: "active",
                },
              },
            },
          }),
        );
        assert.equal(
          (
            await api(second, joined.schoolId, "/web/academics", {
              legacy: false,
            })
          ).status,
          200,
        );
        assert.equal(
          (
            await api(operator, joined.schoolId, "/web/workspace", {
              legacy: false,
            })
          ).status,
          401,
        );
        assert.equal(
          (await publicPost("/web/auth/activate-owner", redeem)).status,
          409,
        );
      },
    );
    await t.test(
      "reissue, expiry, revocation and stale versions control outstanding activation",
      async () => {
        const id = randomUUID();
        let r = await ok(
          await command(operator, "onboarding.create", id, {
            schoolName: "Unactivated institution",
            ownerEmail: "pending@platform.test",
            verified: true,
            reason: "Owner verified",
          }),
        );
        await pool.query(
          "UPDATE platform_onboardings SET expires_at=now()-interval '1 second' WHERE id=$1",
          [id],
        );
        assert.equal(
          (
            await publicPost("/web/auth/activate-owner", {
              activationToken: r.activationToken,
              name: "Pending Owner",
              password,
            })
          ).status,
          409,
        );
        const oldToken = r.activationToken;
        r = await ok(
          await command(operator, "onboarding.reissue", id, {
            version: 1,
            reason: "Replace expired handoff",
          }),
        );
        assert.ok(r.activationToken);
        assert.equal(
          (
            await publicPost("/web/auth/activate-owner", {
              activationToken: oldToken,
              name: "Pending Owner",
              password,
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await command(operator, "onboarding.revoke", id, {
              version: 1,
              reason: "Stale review",
            })
          ).status,
          409,
        );
        await ok(
          await command(operator, "onboarding.revoke", id, {
            version: 2,
            reason: "Owner cancelled onboarding",
          }),
        );
        assert.equal(
          (
            await publicPost("/web/auth/activate-owner", {
              activationToken: r.activationToken,
              name: "Pending Owner",
              password,
            })
          ).status,
          409,
        );
      },
    );
    await t.test(
      "suspension waits for tenant work, blocks invitations and isolates shared identities; resume does not revive old school sessions",
      async () => {
        const shared = await login("owner-b@admin.test");
        assert.equal(
          (await api(shared, b.schoolId, "/web/workspace")).status,
          200,
        );
        assert.equal(
          (
            await api(shared, joined.schoolId, "/web/workspace", {
              legacy: false,
            })
          ).status,
          200,
        );
        const token = (
          await service.login({ email: "owner-b@admin.test", password })
        ).accessToken;
        const invite = await service.invite(token, b.schoolId, {
          email: "suspended-invite@platform.test",
          role: "staff",
        });
        const client = await pool.connect();
        let finished = false,
          response;
        try {
          await client.query("BEGIN");
          await client.query(
            "SELECT pg_advisory_xact_lock_shared(hashtextextended($1,808))",
            [b.schoolId],
          );
          response = command(operator, "institution.suspend", b.schoolId, {
            version: 1,
            reason: "Institution access paused after review",
          }).then((r) => {
            finished = true;
            return r;
          });
          await new Promise((r) => setTimeout(r, 100));
          assert.equal(finished, false);
          await client.query("COMMIT");
        } finally {
          await client.query("ROLLBACK");
          client.release();
        }
        await ok(await response);
        assert.equal(
          (await api(shared, b.schoolId, "/web/workspace")).status,
          423,
        );
        assert.equal(
          (
            await api(shared, joined.schoolId, "/web/workspace", {
              legacy: false,
            })
          ).status,
          200,
        );
        await assert.rejects(
          service.getSchool(token, b.schoolId),
          (e) => e.code === "TENANT_SUSPENDED",
        );
        assert.equal(
          (
            await publicPost("/web/auth/activate", {
              invitationToken: invite.invitationToken,
              name: "Suspended Invitation",
              password,
            })
          ).status,
          423,
        );
        const choices = await (
          await fetch(base + "/web/session", {
            headers: { Cookie: shared.cookie },
          })
        ).json();
        assert.equal(
          choices.choices.some((c) => c.schoolId === b.schoolId),
          false,
        );
        assert.equal(
          (
            await command(operator, "institution.resume", b.schoolId, {
              version: 1,
              reason: "Stale resume",
            })
          ).status,
          409,
        );
        await ok(
          await command(operator, "institution.resume", b.schoolId, {
            version: 2,
            reason: "Institution cleared for access",
          }),
        );
        assert.equal(
          (await api(shared, b.schoolId, "/web/workspace")).status,
          401,
        );
        assert.equal(
          (
            await api(
              await login("owner-b@admin.test"),
              b.schoolId,
              "/web/workspace",
            )
          ).status,
          200,
        );
      },
    );
    await t.test(
      "audit failure rolls back suspension, session revocation and operation receipts; lifecycle updates reject competing stale decisions",
      async () => {
        assert.equal(
          (await api(ownerA, a.schoolId, "/web/workspace")).status,
          200,
        );
        const operationId = randomUUID();
        await pool.query(
          "CREATE FUNCTION reject_platform_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture audit failure'; END $$; CREATE TRIGGER reject_platform_audit BEFORE INSERT ON platform_audit FOR EACH ROW EXECUTE FUNCTION reject_platform_audit()",
        );
        try {
          assert.equal(
            (
              await command(
                operator,
                "institution.suspend",
                a.schoolId,
                { version: 1, reason: "Must roll back" },
                operationId,
              )
            ).status,
            500,
          );
          const school = (
            await pool.query(
              "SELECT status,lifecycle_version FROM schools WHERE id=$1",
              [a.schoolId],
            )
          ).rows[0];
          assert.deepEqual(school, { status: "active", lifecycle_version: 1 });
          assert.equal(
            (
              await pool.query(
                "SELECT 1 FROM platform_commands WHERE operation_id=$1",
                [operationId],
              )
            ).rowCount,
            0,
          );
          assert.equal(
            (await api(ownerA, a.schoolId, "/web/workspace")).status,
            200,
          );
        } finally {
          await pool.query(
            "DROP TRIGGER reject_platform_audit ON platform_audit; DROP FUNCTION reject_platform_audit()",
          );
        }
        const results = await Promise.all([
          command(operator, "institution.suspend", a.schoolId, {
            version: 1,
            reason: "Concurrent review one",
          }),
          command(operator, "institution.suspend", a.schoolId, {
            version: 1,
            reason: "Concurrent review two",
          }),
        ]);
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
        await ok(
          await command(operator, "institution.resume", a.schoolId, {
            version: 2,
            reason: "Restore fixture access",
          }),
        );
        await assert.rejects(
          pool.query("UPDATE platform_audit SET reason='overwrite'"),
          /append-only/,
        );
        await assert.rejects(
          pool.query("DELETE FROM platform_audit"),
          /append-only/,
        );
        await assert.rejects(
          pool.query("TRUNCATE platform_audit"),
          /append-only/,
        );
      },
    );
    await t.test(
      "real browser onboarding retries safely, owner activates privately and mobile suspension is enforced",
      { skip: process.env.SCHOLAR_WEB_PLATFORM_E2E !== "1" },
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
        const adminChild = spawn(
          process.execPath,
          [
            resolve("../ADMIN/node_modules/vite/bin/vite.js"),
            "--host",
            "127.0.0.1",
            "--port",
            String(adminPort),
            "--strictPort",
          ],
          {
            cwd: resolve("../ADMIN"),
            env: { ...process.env, SCHOLAR_API_TARGET: base },
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let adminOutput = "";
        adminChild.stdout.on("data", (x) => (adminOutput += x));
        adminChild.stderr.on("data", (x) => (adminOutput += x));
        cleanup.push(async () => {
          if (adminChild.exitCode === null) {
            adminChild.kill();
            await new Promise((r) => adminChild.once("exit", r));
          }
        });
        for (let i = 0; i < 100; i++) {
          try {
            if ((await fetch(adminOrigin)).ok) break;
          } catch {}
          if (adminChild.exitCode !== null || i === 99)
            throw new Error(adminOutput);
          await new Promise((r) => setTimeout(r, 100));
        }
        const { chromium, expect } = await import("@playwright/test");
        const browser = await chromium.launch({
          channel: "msedge",
          headless: true,
        });
        cleanup.push(() => browser.close());
        const p = await browser.newPage({
          viewport: { width: 1440, height: 1050 },
        });
        platformPage = p;
        await p.goto(adminOrigin);
        await p.getByLabel("Email address").fill(bootstrap.email);
        await p.getByLabel("Password", { exact: true }).fill(password);
        await p.getByRole("button", { name: "Sign in", exact: true }).click();
        const platformNav = p.getByRole("navigation", {
          name: "Platform navigation",
          exact: true,
        });
        await expect(platformNav).toBeVisible();
        await p
          .getByRole("button", { name: "Collapse sidebar", exact: true })
          .click();
        await expect(
          p.getByRole("button", { name: "Expand sidebar", exact: true }),
        ).toBeVisible();
        await platformNav
          .getByRole("button", { name: "Monitoring", exact: true })
          .click();
        await expect(
          platformNav.getByRole("button", { name: "Monitoring", exact: true }),
        ).toHaveAttribute("aria-current", "page");
        await p
          .getByRole("button", { name: "Expand sidebar", exact: true })
          .click();
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await p.screenshot({
          path: resolve("dist/ui-review/admin-sidebar-desktop.png"),
          fullPage: true,
          animations: "disabled",
        });
        await p.getByRole("button", { name: "Plans", exact: true }).click();
        await p
          .getByRole("button", { name: "Create plan", exact: true })
          .click();
        await p
          .getByLabel("Plan name", { exact: true })
          .fill("Browser annual plan");
        await p
          .getByLabel("Price in minor units", { exact: false })
          .fill("120000");
        await p.getByLabel("Billing interval").selectOption("12");
        await p
          .getByLabel("Decision reason")
          .fill("Approve browser fixture annual plan");
        await p
          .getByRole("button", { name: "Confirm platform change", exact: true })
          .click();
        const browserPlanId = await p
          .getByRole("row")
          .filter({ hasText: "Browser annual plan" })
          .locator("code")
          .innerText();
        // Historical billing handoffs remain API-compatible; direct tenant UI has a dedicated acceptance test.
        const legacyHandoff = await ok(
          await command(operator, "onboarding.create", randomUUID(), {
            schoolName: "Browser tertiary institution",
            ownerEmail: "browser-owner@platform.test",
            verified: true,
            reason: "Historical billing fixture",
          }),
        );
        await ok(
          await publicPost("/web/auth/activate-owner", {
            activationToken: legacyHandoff.activationToken,
            name: "Browser Owner",
            password,
          }),
        );
        const owner = await browser.newPage({
          viewport: { width: 390, height: 844 },
        });
        await owner.goto(origin);
        await owner
          .getByLabel("Email address")
          .fill("browser-owner@platform.test");
        await p
          .getByRole("button", { name: "Subscriptions", exact: true })
          .click();
        await p
          .getByRole("row")
          .filter({ hasText: "Browser tertiary institution" })
          .getByRole("button", { name: "Issue invoice", exact: true })
          .click();
        await p
          .getByLabel("Invoice plan ID", { exact: true })
          .fill(browserPlanId);
        const localDate = (offset) => {
          const d = new Date(Date.now() + offset);
          return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
            .toISOString()
            .slice(0, 16);
        };
        await p
          .getByLabel("Invoice coverage starts")
          .fill(localDate(-86400000));
        await p
          .getByLabel("Invoice coverage ends")
          .fill(localDate(30 * 86400000));
        await p
          .getByLabel("Decision reason")
          .fill("Invoice browser institution coverage");
        await p
          .getByRole("button", { name: "Confirm platform change", exact: true })
          .click();
        await p.getByRole("button", { name: "Invoices", exact: true }).click();
        const invoiceRow = p
          .getByRole("row")
          .filter({ hasText: "Browser tertiary institution" });
        await invoiceRow
          .getByRole("button", { name: "Record payment", exact: true })
          .click();
        await p.getByLabel("Payment amount in minor units").fill("120000");
        await p.getByLabel("Payment reference").fill("BROWSER-BANK-001");
        await p.getByLabel("Received at").fill(localDate(-60000));
        await p
          .getByLabel("Decision reason")
          .fill("Bank statement entry verified");
        await p
          .getByRole("button", { name: "Confirm platform change", exact: true })
          .click();
        await expect(invoiceRow).toContainText("Settled");
        await invoiceRow
          .getByRole("button", { name: "Issue / reissue licence", exact: true })
          .click();
        await p
          .getByLabel("Decision reason")
          .fill("Deliver licence to verified owner");
        await p
          .getByRole("button", { name: "Confirm platform change", exact: true })
          .click();
        await expect(p.locator(".licence-secret")).toBeVisible();
        const licenceKey = await p.locator(".licence-secret").innerText();
        await owner.getByLabel("Password", { exact: true }).fill(password);
        await owner
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await expect(owner.getByRole("alert")).toContainText(
          "active subscription",
        );
        await owner
          .getByText("Redeem institution licence", { exact: true })
          .click();
        await owner.getByLabel("Licence key", { exact: true }).fill(licenceKey);
        let loseRedemption = true;
        await owner.route("**/web/subscription/redeem", async (route) => {
          if (loseRedemption) {
            loseRedemption = false;
            await route.fetch();
            await route.abort("failed");
          } else await route.continue();
        });
        await owner
          .getByRole("button", { name: "Redeem licence", exact: true })
          .click();
        await expect(
          owner.getByRole("button", {
            name: "Retry licence redemption",
            exact: true,
          }),
        ).toBeVisible();
        await owner
          .getByRole("button", {
            name: "Retry licence redemption",
            exact: true,
          })
          .click();
        await expect(owner.getByRole("heading", { level: 1 })).toContainText(
          "Hello",
        );
        await p.getByRole("button", { name: "Payments", exact: true }).click();
        const paymentRow = p
          .getByRole("row")
          .filter({ hasText: "Browser tertiary institution" });
        await paymentRow
          .getByRole("button", { name: "Reverse payment", exact: true })
          .click();
        await p
          .getByLabel("Decision reason")
          .fill("Correct manual record; review redeemed coverage separately");
        await p
          .getByRole("button", { name: "Confirm platform change", exact: true })
          .click();
        await expect(paymentRow).toContainText("Reversed");
        await p.getByRole("button", { name: "Invoices", exact: true }).click();
        await expect(invoiceRow).toContainText("Coverage redeemed");
        await expect(
          invoiceRow.getByRole("button", {
            name: "Issue / reissue licence",
            exact: true,
          }),
        ).toHaveCount(0);
        // A financial correction does not silently cancel already redeemed coverage.
        await owner
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(owner.getByRole("heading", { level: 1 })).toContainText(
          "Hello",
        );
        await p
          .getByRole("button", { name: "Monitoring", exact: true })
          .click();
        const monitor = p.getByRole("region", {
          name: "Platform monitoring",
          exact: true,
        });
        await expect(
          monitor.getByRole("heading", {
            name: "Platform monitoring",
            exact: true,
          }),
        ).toBeVisible();
        await monitor
          .getByLabel("Search institution", { exact: true })
          .fill("Browser tertiary");
        await monitor
          .getByRole("button", { name: "Apply filters", exact: true })
          .click();
        const tenantRow = monitor
          .getByRole("region", { name: "Tenant directory", exact: true })
          .getByRole("row")
          .filter({ hasText: "Browser tertiary institution" });
        await tenantRow
          .getByRole("button", { name: "View institution", exact: true })
          .click();
        await expect(
          monitor.getByRole("heading", {
            name: "Browser tertiary institution",
            exact: true,
          }),
        ).toBeVisible();
        await expect(monitor).toContainText("browser-owner@platform.test");
        await monitor
          .getByRole("button", { name: "Invoices", exact: true })
          .click();
        await expect(
          monitor.getByRole("region", {
            name: "Invoices records",
            exact: true,
          }),
        ).toContainText(/120[,\s]?000/);
        await monitor
          .getByRole("button", { name: "Payments", exact: true })
          .click();
        await expect(
          monitor.getByRole("region", {
            name: "Payments records",
            exact: true,
          }),
        ).toContainText("Correct manual record");
        await monitor
          .getByRole("button", { name: "Licences", exact: true })
          .click();
        await expect(
          monitor.getByRole("region", {
            name: "Licences records",
            exact: true,
          }),
        ).toContainText("redeemed");
        await p.setViewportSize({ width: 390, height: 844 });
        const menuToggle = p.getByRole("button", {
          name: "Open platform navigation",
          exact: true,
        });
        await expect(platformNav).toBeHidden();
        await menuToggle.click();
        await expect(platformNav).toBeVisible();
        await p.keyboard.press("Escape");
        await expect(platformNav).toBeHidden();
        await expect(menuToggle).toBeFocused();
        await menuToggle.click();
        await p.screenshot({
          path: resolve("dist/ui-review/admin-sidebar-mobile.png"),
          fullPage: false,
          animations: "disabled",
        });
        await platformNav
          .getByRole("button", { name: "Monitoring", exact: true })
          .focus();
        await p.keyboard.press("Escape");

        assert.equal(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await p.screenshot({
          path: resolve("dist/ui-review/web-11-tenant-mobile.png"),
          fullPage: true,
        });
        await monitor
          .getByRole("button", {
            name: "Back to tenant directory",
            exact: true,
          })
          .click();
        await expect(
          monitor.getByRole("region", {
            name: "Tenant directory",
            exact: true,
          }),
        ).toContainText("Browser tertiary institution");
        await p.context().setOffline(true);
        await expect(monitor.getByRole("alert")).toContainText(
          "Connection lost",
        );
        await expect(
          monitor.getByRole("region", {
            name: "Tenant directory",
            exact: true,
          }),
        ).toHaveCount(0);
        await p.context().setOffline(false);
        await monitor
          .getByRole("button", { name: "Refresh monitoring", exact: true })
          .click();
        await expect(
          monitor.getByRole("region", {
            name: "Tenant directory",
            exact: true,
          }),
        ).toContainText("Browser tertiary institution");
        await p.setViewportSize({ width: 1440, height: 1050 });
        await p.getByRole("button", { name: "Tenants", exact: true }).click();
        await p
          .getByRole("row")
          .filter({ hasText: "Browser tertiary institution" })
          .getByRole("button", { name: "View tenant", exact: true })
          .click();
        const acceptLifecycle = (dialog) =>
          dialog.type() === "prompt"
            ? dialog.accept("Institution review fixture")
            : dialog.accept();
        p.on("dialog", acceptLifecycle);
        await p
          .getByRole("button", { name: "Block tenant", exact: true })
          .click();
        await expect(
          p.getByRole("region", { name: "Tenants", exact: true }),
        ).toContainText("Blocked");
        await owner
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(owner.getByRole("alert")).toContainText(
          "This institution is suspended",
        );
        await p
          .getByRole("button", { name: "Activate tenant", exact: true })
          .click();
        await expect(
          p.getByRole("button", { name: "Block tenant", exact: true }),
        ).toBeVisible();
        p.off("dialog", acceptLifecycle);
        await p.setViewportSize({ width: 390, height: 844 });
        assert.equal(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        assert.deepEqual(
          await p.evaluate(() => [localStorage.length, sessionStorage.length]),
          [0, 0],
        );
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await p
          .getByRole("button", {
            name: "Open platform navigation",
            exact: true,
          })
          .click();
        await platformNav
          .getByRole("button", { name: "Plans", exact: true })
          .click();
        await expect(platformNav).toBeHidden();
        await expect(
          p.getByRole("button", { name: "Create plan", exact: true }),
        ).toBeVisible();
        await p.screenshot({
          path: resolve("dist/ui-review/web-08-platform-mobile.png"),
          fullPage: true,
        });
      },
    );
    await t.test(
      "metadata and audit pages are bounded and ordered without exposing tenant payloads",
      async () => {
        await pool.query(
          "INSERT INTO schools(id,name) SELECT gen_random_uuid(),'Pagination institution '||n FROM generate_series(1,105)n",
        );
        const page = await ok(await catalog(operator));
        assert.equal(page.rows.length, 100);
        assert.ok(page.next);
        const next = await ok(
          await catalog(operator, "institutions", { after: page.next }),
        );
        assert.ok(next.rows.length > 0);
        assert.ok(next.rows.every((r) => r.id > page.next));
        assert.doesNotMatch(
          JSON.stringify(page),
          /password|student|token_hash/,
        );
        await pool.query(
          "INSERT INTO platform_audit(event,reason) SELECT 'fixture.event','Pagination fixture' FROM generate_series(1,120)",
        );
        const audit = await ok(await catalog(operator, "audit"));
        assert.equal(audit.rows.length, 100);
        for (let i = 1; i < audit.rows.length; i++)
          assert.ok(
            BigInt(audit.rows[i].sequence) > BigInt(audit.rows[i - 1].sequence),
          );
        assert.equal(
          (await catalog(operator, "audit", { after: "9223372036854775808" }))
            .status,
          400,
        );
      },
    );
    await t.test(
      "operator revocation blocks old browser sessions and outstanding handoffs; another operator may reissue",
      async () => {
        await bootstrapPlatformOperator(pool, {
          email: "second-operator@platform.test",
          name: "Second Operator",
          password,
          reason: "Verified second fixture operator",
        });
        const second = await login("second-operator@platform.test");
        const id = randomUUID();
        const invitation = await ok(
          await command(operator, "onboarding.create", id, {
            schoolName: "Issuer verification institution",
            ownerEmail: "issuer-owner@platform.test",
            verified: true,
            reason: "Owner verified before handoff",
          }),
        );
        const operationId = randomUUID();
        await ok(
          await command(
            second,
            "onboarding.reissue",
            id,
            { version: 1, reason: "Second operator verified handoff" },
            operationId,
          ),
        );
        assert.equal(
          (
            await command(
              operator,
              "onboarding.reissue",
              id,
              { version: 1, reason: "Second operator verified handoff" },
              operationId,
            )
          ).status,
          409,
        );
        const pendingId = randomUUID();
        const pendingOwner = await ok(
          await command(operator, "onboarding.create", pendingId, {
            schoolName: "Revoked issuer institution",
            ownerEmail: "revoked-owner@platform.test",
            verified: true,
            reason: "Owner verified by original issuer",
          }),
        );
        await revokePlatformOperator(pool, {
          email: bootstrap.email,
          reason: "Remove fixture operator access",
        });
        assert.equal((await catalog(operator)).status, 403);
        assert.equal(
          (
            await publicPost("/web/auth/activate-owner", {
              activationToken: pendingOwner.activationToken,
              name: "Issuer Owner",
              password,
            })
          ).status,
          409,
        );
        const issued = await ok(
          await command(second, "onboarding.reissue", pendingId, {
            version: 1,
            reason: "Active operator reverified owner and reissued handoff",
          }),
        );
        assert.ok(issued.activationToken);
        await ok(
          await publicPost("/web/auth/activate-owner", {
            activationToken: issued.activationToken,
            name: "Reverified Owner",
            password,
          }),
        );
        await assert.rejects(
          revokePlatformOperator(pool, {
            email: "second-operator@platform.test",
            reason: "Cannot remove final active operator",
          }),
          (e) => e.code === "LAST_PLATFORM_OPERATOR",
        );
        if (platformPage) {
          await platformPage
            .getByRole("button", { name: "Refresh platform", exact: true })
            .click();
          const { expect } = await import("@playwright/test");
          await expect(
            platformPage.getByRole("heading", {
              name: "Platform administration",
              exact: true,
            }),
          ).toHaveCount(0);
        }
      },
    );
    await t.test(
      "complete platform database backup and isolated restore",
      { skip: process.env.SCHOLAR_RECOVERY_E2E !== "1" },
      async (t) => {
        const { verifyRecovery } = await import("./recovery-fixture.js");
        await verifyRecovery(t, pool);
      },
    );
  },
);

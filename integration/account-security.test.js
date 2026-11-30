import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { bootstrapPlatformOperator } from "../src/platform-bootstrap.js";
import { resetOperatorMfa } from "../src/account-security.js";
import { totp, unseal, loadDatabaseAccountKey } from "../src/account-crypto.js";
import { hashToken } from "../src/security.js";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { resolve, join } from "node:path";
import { mkdir, writeFile, readFile } from "node:fs/promises";

test(
  "operator MFA, recovery and encrypted local account delivery",
  { timeout: 240000 },
  async (t) => {
    const { pool, cleanup, directory } = await postgresFixture(t);
    await migrate(pool);
    const securityKey = randomBytes(32),
      service = createService(pool, { securityKey }),
      password = "Scholar Security Fixture Password!";
    const email = "operator@security.test";
    const op = await bootstrapPlatformOperator(pool, {
      email,
      name: "Security operator",
      password,
      reason: "Verified fixture identity",
    });
    const tenant = await service.provision({
      schoolName: "Security institution",
      email: "owner@security.test",
      name: "Institution owner",
      password,
    });
    const s = createServer();
    await new Promise((r) => s.listen(0, "127.0.0.1", r));
    const port = s.address().port;
    await new Promise((r) => s.close(r));
    const adminOrigin = "http://127.0.0.1:" + port,
      webOrigin = "http://127.0.0.1:5173";
    const server = createApp({
      service,
      webOnly: true,
      adminOrigin,
      webOrigin,
      authLimit: 1000,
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
          Origin: path.startsWith("/admin") ? adminOrigin : webOrigin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const api = (auth, path, body) =>
      fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: {
          Cookie: auth.cookie,
          Origin: adminOrigin,
          "Content-Type": "application/json",
          "X-Scholar-CSRF": auth.csrf,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const ok = async (response) => {
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    async function login(pass = password) {
      const r = await publicPost("/admin/auth/login", {
        email,
        password: pass,
      });
      assert.equal(r.status, 200);
      const cookie = r.headers.get("set-cookie").split(";")[0];
      const session = await ok(await api({ cookie }, "/admin/session"));
      return { cookie, csrf: session.csrfToken, session };
    }
    let initial = await login(),
      setup,
      codes;
    await t.test(
      "password-authenticated operators have immediate access; retained MFA APIs are encrypted and CSRF protected",
      async () => {
        assert.equal(initial.session.mfaRequired, false);
        assert.equal((await api(initial, "/admin/platform")).status, 200);
        assert.equal(
          (await api(initial, "/admin/monitoring/summary")).status,
          200,
        );
        assert.equal(
          (await api({ ...initial, csrf: "wrong" }, "/admin/mfa/begin", {}))
            .status,
          403,
        );
        setup = await ok(await api(initial, "/admin/mfa/begin", {}));
        assert.match(setup.secret, /^[A-Z2-7]{32}$/);
        assert.equal(
          (await ok(await api(initial, "/admin/mfa/begin", {}))).secret,
          setup.secret,
        );
        const stored = (
          await pool.query("SELECT * FROM platform_mfa WHERE user_id=$1", [
            op.userId,
          ])
        ).rows[0];
        assert.ok(!JSON.stringify(stored).includes(setup.secret));
        assert.equal(stored.enrolled_at, null);
        const valid = totp(setup.secret),
          wrong = valid === "000000" ? "111111" : "000000";
        assert.equal(
          (await api(initial, "/admin/mfa/verify", { code: wrong })).status,
          400,
        );
        const verified = await ok(
          await api(initial, "/admin/mfa/verify", { code: valid }),
        );
        codes = verified.recoveryCodes;
        assert.equal(codes.length, 10);
        assert.equal(
          (await ok(await api(initial, "/admin/session"))).mfaRequired,
          false,
        );
        assert.equal(
          (await api(initial, "/admin/monitoring/summary")).status,
          200,
        );
        const hashes = (await pool.query("SELECT * FROM platform_mfa_recovery"))
          .rows;
        for (const code of codes)
          assert.ok(!JSON.stringify(hashes).includes(code));
        assert.equal((await api(initial, "/admin/mfa/begin", {})).status, 409);
      },
    );
    await t.test(
      "step replay, persistent failed-attempt locks and one-use recovery codes hold across sessions",
      async () => {
        const next = await login();
        const last = (
          await pool.query(
            "SELECT last_step FROM platform_mfa WHERE user_id=$1",
            [op.userId],
          )
        ).rows[0].last_step;
        assert.equal(
          (
            await api(next, "/admin/mfa/verify", {
              code: totp(setup.secret, Number(last)),
            })
          ).status,
          400,
        );
        for (let i = 0; i < 4; i++)
          assert.equal(
            (await api(next, "/admin/mfa/verify", { code: "not-a-valid-code" }))
              .status,
            400,
          );
        const another = await login();
        assert.equal(
          (await api(another, "/admin/mfa/verify", { code: codes[0] })).status,
          429,
        );
        await pool.query(
          "UPDATE platform_mfa SET locked_until=now()-interval '1 second' WHERE user_id=$1",
          [op.userId],
        );
        await ok(await api(another, "/admin/mfa/verify", { code: codes[0] }));
        assert.equal(
          (await api(next, "/admin/mfa/verify", { code: codes[0] })).status,
          400,
        );
        const a = await login(),
          b = await login();
        const responses = await Promise.all([
          api(a, "/admin/mfa/verify", { code: codes[1] }),
          api(b, "/admin/mfa/verify", { code: codes[1] }),
        ]);
        assert.deepEqual(responses.map((r) => r.status).sort(), [200, 400]);
      },
    );
    await t.test(
      "recovery is generic and throttled, encrypted messages contain no plaintext tokens, password reset preserves MFA",
      async () => {
        const unknown = await ok(
          await publicPost("/admin/auth/request-recovery", {
            email: "absent@security.test",
          }),
        );
        const known = await ok(
          await publicPost("/admin/auth/request-recovery", { email }),
        );
        assert.deepEqual(unknown, known);
        await ok(await publicPost("/web/auth/request-recovery", { email }));
        const rows = (
          await pool.query(
            "SELECT * FROM account_outbox WHERE recipient=$1 AND kind='password-recovery'",
            [email],
          )
        ).rows;
        assert.equal(rows.length, 1);
        const token = unseal(
          securityKey,
          "outbox:" + rows[0].id,
          rows[0].payload_encrypted,
        ).token;
        assert.ok(!JSON.stringify(rows[0]).includes(token));
        const nextPassword = "Scholar Changed Fixture Password!";
        await ok(
          await publicPost("/admin/auth/recover", {
            recoveryToken: token,
            password: nextPassword,
          }),
        );
        assert.equal((await api(initial, "/admin/session")).status, 401);
        assert.equal(
          (
            await publicPost("/admin/auth/recover", {
              recoveryToken: token,
              password: nextPassword,
            })
          ).status,
          409,
        );
        const fresh = await login(nextPassword);
        assert.equal(fresh.session.mfaRequired, false);
        await ok(await api(fresh, "/admin/mfa/verify", { code: codes[2] }));
        assert.equal((await api(fresh, "/admin/platform")).status, 200);
        // Restore fixture password with another valid recovery record for the browser case.
        await pool.query(
          "UPDATE account_delivery_limits SET requested_at=now()-interval '2 minutes' WHERE user_id=$1",
          [op.userId],
        );
        await ok(await publicPost("/admin/auth/request-recovery", { email }));
        const message = (
          await pool.query(
            "SELECT * FROM account_outbox WHERE recipient=$1 ORDER BY created_at DESC LIMIT 1",
            [email],
          )
        ).rows[0];
        await ok(
          await publicPost("/admin/auth/recover", {
            recoveryToken: unseal(
              securityKey,
              "outbox:" + message.id,
              message.payload_encrypted,
            ).token,
            password,
          }),
        );
      },
    );
    await t.test(
      "audited server recovery resets MFA, revokes platform sessions and requires fresh enrollment",
      async () => {
        const auth = await login();
        await ok(await api(auth, "/admin/mfa/verify", { code: codes[3] }));
        await resetOperatorMfa(pool, {
          email,
          reason: "Verified device loss through independent fixture channel",
        });
        assert.equal((await api(auth, "/admin/session")).status, 401);
        const fresh = await login();
        assert.equal(fresh.session.mfaRequired, false);
        assert.equal(
          (
            await pool.query(
              "SELECT * FROM platform_mfa_recovery WHERE user_id=$1",
              [op.userId],
            )
          ).rowCount,
          0,
        );
        const state = await ok(await api(fresh, "/admin/mfa/begin", {}));
        const response = await ok(
          await api(fresh, "/admin/mfa/verify", { code: totp(state.secret) }),
        );
        codes = response.recoveryCodes;
        initial = fresh;
      },
    );
    await t.test(
      "MFA audit failure rolls back recovery-code use and verification; stale challenges cannot enroll",
      async () => {
        const auth = await login();
        await pool.query(
          "CREATE FUNCTION reject_mfa_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture MFA audit failure'; END $$; CREATE TRIGGER reject_mfa_audit BEFORE INSERT ON platform_audit FOR EACH ROW EXECUTE FUNCTION reject_mfa_audit()",
        );
        try {
          assert.equal(
            (await api(auth, "/admin/mfa/verify", { code: codes[4] })).status,
            500,
          );
        } finally {
          await pool.query(
            "DROP TRIGGER reject_mfa_audit ON platform_audit; DROP FUNCTION reject_mfa_audit()",
          );
        }
        assert.equal(
          (await ok(await api(auth, "/admin/session"))).mfaRequired,
          false,
        );
        await ok(await api(auth, "/admin/mfa/verify", { code: codes[4] }));
        const expired = await login();
        await pool.query(
          "UPDATE browser_sessions SET created_at=now()-interval '11 minutes' WHERE token_hash=$1",
          [hashToken(expired.cookie.split("=")[1])],
        );
        assert.equal((await api(expired, "/admin/session")).status, 200);
        assert.equal((await api(expired, "/admin/platform")).status, 200);
        assert.equal(
          (await api(expired, "/admin/mfa/verify", { code: codes[5] })).status,
          401,
        );
      },
    );
    await t.test(
      "owner invitations queue locally in the same audited transaction and remain single-use",
      async () => {
        const id = randomUUID();
        const input = {
          operationId: randomUUID(),
          subjectId: id,
          action: "onboarding.create",
          input: {
            schoolName: "Invited institution",
            ownerEmail: "invited@security.test",
            verified: true,
            reason: "Verified owner",
          },
        };
        const r = await ok(
          await api(initial, "/admin/platform/commands", input),
        );
        const message = (
          await pool.query(
            "SELECT * FROM account_outbox WHERE kind='owner-activation' AND recipient='invited@security.test'",
          )
        ).rows[0];
        assert.equal(
          unseal(securityKey, "outbox:" + message.id, message.payload_encrypted)
            .token,
          r.activationToken,
        );
        assert.ok(!JSON.stringify(message).includes(r.activationToken));
        await ok(await api(initial, "/admin/platform/commands", input));
        assert.equal(
          (
            await pool.query(
              "SELECT count(*) FROM account_outbox WHERE recipient='invited@security.test'",
            )
          ).rows[0].count,
          "1",
        );
        await pool.query(
          "CREATE FUNCTION fail_security_outbox() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture delivery failure'; END $$; CREATE TRIGGER fail_security_outbox BEFORE INSERT ON account_outbox FOR EACH ROW EXECUTE FUNCTION fail_security_outbox()",
        );
        const failedId = randomUUID();
        try {
          assert.equal(
            (
              await api(initial, "/admin/platform/commands", {
                ...input,
                operationId: randomUUID(),
                subjectId: failedId,
                input: { ...input.input, ownerEmail: "rollback@security.test" },
              })
            ).status,
            500,
          );
        } finally {
          await pool.query(
            "DROP TRIGGER fail_security_outbox ON account_outbox; DROP FUNCTION fail_security_outbox()",
          );
        }
        assert.equal(
          (
            await pool.query("SELECT * FROM platform_onboardings WHERE id=$1", [
              failedId,
            ])
          ).rowCount,
          0,
        );
        assert.equal(
          (
            await fetch(base + "/admin/mail/inbox", {
              headers: { Origin: adminOrigin },
            })
          ).status,
          404,
        );
        assert.equal((await publicPost("/web/mfa/begin", {})).status, 404);
      },
    );
    await t.test(
      "account security data restores with its separately preserved encryption key",
      { skip: process.env.SCHOLAR_RECOVERY_E2E !== "1" },
      async (t) => {
        const { verifyRecovery } = await import("./recovery-fixture.js");
        const restored = await verifyRecovery(t, pool, { email, password });
        const keyPath = join(directory, "restore-account-security.key");
        await assert.rejects(
          loadDatabaseAccountKey(restored, keyPath),
          /ACCOUNT_SECURITY_KEY_REQUIRED/,
        );
        await assert.rejects(readFile(keyPath), { code: "ENOENT" });
        await writeFile(keyPath, securityKey, { mode: 0o600 });
        assert.deepEqual(
          await loadDatabaseAccountKey(restored, keyPath),
          securityKey,
        );
        await writeFile(keyPath, randomBytes(32));
        await assert.rejects(loadDatabaseAccountKey(restored, keyPath));
        await writeFile(keyPath, securityKey);
        const restoredService = createService(restored, { securityKey });
        const auth = await restoredService.login({ email, password });
        await restoredService.openBrowserSession(auth.accessToken, "platform");
        await restoredService.platformMfaVerify(auth.accessToken, {
          code: codes[6],
        });
        assert.equal(
          (await restoredService.platformMfaState(auth.accessToken)).verified,
          true,
        );
        const message = (
          await restored.query("SELECT * FROM account_outbox LIMIT 1")
        ).rows[0];
        assert.ok(
          unseal(securityKey, "outbox:" + message.id, message.payload_encrypted)
            .token,
        );
      },
    );
    await t.test(
      "real browser opens dashboard immediately after password sign-in and supports recovery",
      { skip: process.env.SCHOLAR_SECURITY_E2E !== "1" },
      async () => {
        await resetOperatorMfa(pool, {
          email,
          reason: "Fresh browser enrollment fixture",
        });
        const child = spawn(
          process.execPath,
          [
            resolve("../ADMIN/node_modules/vite/bin/vite.js"),
            "--host",
            "127.0.0.1",
            "--port",
            String(port),
            "--strictPort",
          ],
          {
            cwd: resolve("../ADMIN"),
            env: { ...process.env, SCHOLAR_API_TARGET: base },
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let output = "";
        child.stdout.on("data", (b) => (output += b));
        child.stderr.on("data", (b) => (output += b));
        cleanup.push(async () => {
          if (child.exitCode === null) {
            child.kill();
            await new Promise((r) => child.once("exit", r));
          }
        });
        for (let i = 0; i < 100; i++) {
          try {
            if ((await fetch(adminOrigin)).ok) break;
          } catch {}
          if (i === 99 || child.exitCode !== null) throw new Error(output);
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
        await p.goto(adminOrigin);
        async function browserLogin() {
          await p.getByLabel("Email address", { exact: true }).fill(email);
          await p.getByLabel("Password", { exact: true }).fill(password);
          await p.getByRole("button", { name: "Sign in", exact: true }).click();
        }
        await browserLogin();
        await expect(
          p.getByRole("heading", { name: "Set up operator MFA", exact: true }),
        ).toHaveCount(0);
        await expect(
          p.getByRole("heading", {
            name: "Platform administration",
            exact: true,
          }),
        ).toBeVisible();
        await p
          .getByRole("button", {
            name: "Sign out of control panel",
            exact: true,
          })
          .click();
        await browserLogin();
        await expect(
          p.getByRole("heading", {
            name: "Platform administration",
            exact: true,
          }),
        ).toBeVisible();
        await p
          .getByRole("button", {
            name: "Sign out of control panel",
            exact: true,
          })
          .click();
        await p
          .getByRole("button", { name: "Forgot password", exact: true })
          .click();
        await p.getByLabel("Recovery email").fill("unknown@security.test");
        await p
          .getByRole("button", { name: "Request recovery", exact: true })
          .click();
        await expect(p.getByRole("status")).toContainText(
          "If this account exists",
        );
        assert.equal(
          await p.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await p.screenshot({
          path: resolve("dist/ui-review/web-12-recovery-mobile.png"),
          fullPage: true,
        });
        assert.deepEqual(
          await p.evaluate(() => [localStorage.length, sessionStorage.length]),
          [0, 0],
        );
      },
    );
  },
);

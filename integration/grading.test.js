import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
const policy = () => ({
  name: "Institution scale",
  gpa: true,
  bands: [
    { label: "Fail", minimumHundredths: 0, pass: false, pointsHundredths: 0 },
    {
      label: "Pass",
      minimumHundredths: 5000,
      pass: true,
      pointsHundredths: 200,
    },
  ],
  completion: {
    minimumCreditsHundredths: 12000,
    recognizedLearning: "count_credits",
    requireAllRequiredUnits: true,
    approval: "registrar",
  },
});
test(
  "institution grading policies: tenant boundaries, publication, receipts, concurrency and audit rollback",
  { timeout: 120000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar grading fixture password!";
    const a = await service.provision({
      schoolName: "Grading A",
      email: "a@grading.test",
      name: "Owner A",
      password,
    });
    const b = await service.provision({
      schoolName: "Grading B",
      email: "b@grading.test",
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
      authLimit: 100,
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    const base = "http://127.0.0.1:" + server.address().port;
    async function login(email) {
      const r = await fetch(base + "/web/auth/login", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(r.status, 200);
      const cookie = r.headers.get("set-cookie").split(";")[0];
      const session = await (
        await fetch(base + "/web/session", { headers: { Cookie: cookie } })
      ).json();
      return { cookie, csrf: session.csrfToken };
    }
    const owner = await login("a@grading.test"),
      other = await login("b@grading.test");
    async function api(
      path,
      body,
      auth = owner,
      school = a.schoolId,
      legacy = true,
      workspace = "admin",
    ) {
      const q = new URLSearchParams({
        schoolId: school,
        legacy: String(legacy),
        workspace,
      });
      return fetch(base + "/web/grading-policies" + path + "?" + q, {
        method: body ? "POST" : "GET",
        headers: {
          Origin: origin,
          Cookie: auth.cookie,
          "Content-Type": "application/json",
          "X-Scholar-CSRF": auth.csrf,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    const command = (overrides = {}) => ({
      operationId: randomUUID(),
      action: "save",
      policyId: null,
      version: 0,
      policy: policy(),
      reason: "Approved policy drafting",
      ...overrides,
    });
    assert.equal((await (await api("")).json()).policies.length, 0);
    assert.equal((await api("", null, other)).status, 403);
    const create = command(),
      saved = await api("/commands", create);
    assert.equal(saved.status, 200);
    const draft = await saved.json();
    assert.equal(
      (await (await api("/commands", create)).json()).replayed,
      true,
    );
    assert.equal(
      (await api("/commands", { ...create, reason: "Changed" })).status,
      409,
    );
    assert.equal(
      (
        await api("/preview", {
          policyId: draft.id,
          version: 1,
          scoreHundredths: 4999,
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await (
          await api("/preview", {
            policyId: draft.id,
            version: 1,
            scoreHundredths: 5000,
          })
        ).json()
      ).pass,
      true,
    );
    assert.equal(
      (
        await api("/preview", {
          policyId: draft.id,
          version: 1,
          scoreHundredths: 10001,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await api(
          "/preview",
          { policyId: draft.id, version: 1, scoreHundredths: 5000 },
          other,
          b.schoolId,
        )
      ).status,
      404,
    );
    const token = (await service.login({ email: "a@grading.test", password }))
      .accessToken;
    async function member(email, workspace, role) {
      const invite = await service.inviteWorkspace(token, a.schoolId, {
        email,
        assignment: { workspace, role, scopeIds: [] },
      });
      await service.acceptInvitation({
        invitationToken: invite.invitationToken,
        name: role,
        password,
      });
      return login(email);
    }
    const registrar = await member(
        "registrar@grading.test",
        "admin",
        "registrar",
      ),
      academic = await member(
        "academic@grading.test",
        "admin",
        "academic_admin",
      ),
      tutor = await member("tutor@grading.test", "tutor", "tutor");
    assert.equal(
      (await api("", null, registrar, a.schoolId, false)).status,
      200,
    );
    assert.equal(
      (await api("/commands", command(), registrar, a.schoolId, false)).status,
      403,
    );
    assert.equal(
      (await api("", null, tutor, a.schoolId, false, "tutor")).status,
      403,
    );
    const publications = await Promise.all([
      api(
        "/commands",
        command({
          action: "publish",
          policyId: draft.id,
          version: 1,
          policy: null,
        }),
        academic,
        a.schoolId,
        false,
      ),
      api(
        "/commands",
        command({
          policyId: draft.id,
          version: 1,
          policy: { ...policy(), name: "Concurrent draft" },
        }),
      ),
    ]);
    assert.deepEqual(publications.map((x) => x.status).sort(), [200, 409]);
    let current = (await (await api("")).json()).policies[0];
    if (current.status === "draft") {
      assert.equal(
        (
          await api(
            "/commands",
            command({
              action: "publish",
              policyId: draft.id,
              version: current.version,
              policy: null,
            }),
          )
        ).status,
        200,
      );
      current = (await (await api("")).json()).policies[0];
    }
    assert.equal(
      (
        await api(
          "/commands",
          command({ policyId: draft.id, version: current.version }),
        )
      ).status,
      409,
    );
    await assert.rejects(
      pool.query(
        "UPDATE grading_policies SET payload='{}' WHERE school_id=$1 AND id=$2",
        [a.schoolId, draft.id],
      ),
      /immutable/,
    );
    await assert.rejects(pool.query("TRUNCATE grading_policies"), /immutable/);
    const cloned = await api(
      "/commands",
      command({
        action: "clone",
        policyId: draft.id,
        version: current.version,
        policy: null,
      }),
    );
    assert.equal(cloned.status, 200);
    assert.equal((await cloned.json()).status, "draft");
    await pool.query(
      "CREATE FUNCTION grading_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event LIKE 'grading.%' THEN RAISE EXCEPTION 'grading audit failure'; END IF; RETURN NEW; END; $$",
    );
    await pool.query(
      "CREATE TRIGGER grading_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION grading_audit_fail()",
    );
    const rollback = command();
    assert.equal((await api("/commands", rollback)).status, 500);
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM grading_commands WHERE school_id=$1 AND operation_id=$2",
          [a.schoolId, rollback.operationId],
        )
      ).rowCount,
      0,
    );
    assert.equal((await (await api("")).json()).policies.length, 2);
    await pool.query("DROP TRIGGER grading_audit_fail ON audit_events");
    assert.equal((await api("/commands", rollback)).status, 200);
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM audit_events WHERE school_id=$1 AND event='grading.publish'",
          [a.schoolId],
        )
      ).rowCount,
      1,
    );
    await t.test(
      "policy editor, saved calculator, publication and read-only Registrar on mobile",
      { skip: process.env.SCHOLAR_GRADING_E2E !== "1" },
      async () => {
        const child = spawn(
          process.execPath,
          [
            resolve("../REACT/node_modules/vite/bin/vite.js"),
            "--host",
            "127.0.0.1",
            "--port",
            String(port),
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
        for (let n = 0; n < 100; n++) {
          try {
            if ((await fetch(origin)).ok) break;
          } catch {}
          if (child.exitCode !== null || n === 99) throw new Error(output);
          await new Promise((r) => setTimeout(r, 100));
        }
        const { chromium, expect } = await import("@playwright/test");
        const browser = await chromium.launch({
          channel: "msedge",
          headless: true,
        });
        cleanup.push(() => browser.close());
        async function pageFor(email) {
          const page = await browser.newPage({
            viewport: { width: 1440, height: 1000 },
          });
          await page.goto(origin);
          await page.getByLabel("Email address").fill(email);
          await page.getByLabel("Password", { exact: true }).fill(password);
          await page
            .getByRole("button", { name: "Sign in", exact: true })
            .click();
          await page
            .getByRole("button", { name: "Grading policies", exact: true })
            .click();
          return page;
        }
        const page = await pageFor("a@grading.test"),
          region = page.getByRole("region", {
            name: "Grading policies",
            exact: true,
          });
        await region.getByLabel("Policy version").selectOption(draft.id);
        await expect(region.getByLabel("Policy name")).toBeDisabled();
        await region.getByLabel("Percentage", { exact: true }).fill("49.99");
        await region
          .getByRole("button", { name: "Calculate grade", exact: true })
          .click();
        await expect(region.getByRole("status")).toContainText("Fail");
        await region
          .getByLabel("Reason for this action")
          .fill("Revised institution rules");
        await region
          .getByRole("button", { name: "Copy saved policy to new draft" })
          .click();
        await expect(region.getByRole("status")).toContainText("copied");
        await region.getByLabel("Policy name").fill("Browser policy revision");
        await region
          .getByLabel("Reason for this action")
          .fill("Set revised pass threshold");
        await region.getByLabel("Minimum percentage").nth(1).fill("60");
        await region
          .getByRole("button", { name: "Save draft", exact: true })
          .click();
        await expect(
          region.getByRole("status").filter({ hasText: "Policy saved." }),
        ).toBeVisible();
        await region
          .getByLabel("Reason for this action")
          .fill("Approve configured scale");
        page.once("dialog", (dialog) => dialog.accept());
        await region
          .getByRole("button", { name: "Publish saved draft", exact: true })
          .click();
        await expect(region.getByRole("status")).toContainText("published");
        await expect(region.getByLabel("Policy name")).toBeDisabled();
        await region.getByLabel("Percentage", { exact: true }).fill("59.99");
        await region
          .getByRole("button", { name: "Calculate grade", exact: true })
          .click();
        await expect(region.getByRole("status").last()).toContainText("Fail");
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await page.screenshot({
          path: resolve("dist/ui-review/web-21-policy-desktop.png"),
          fullPage: true,
        });
        const reader = await pageFor("registrar@grading.test");
        await reader.setViewportSize({ width: 390, height: 844 });
        const readRegion = reader.getByRole("region", {
          name: "Grading policies",
          exact: true,
        });
        await readRegion.getByLabel("Policy version").selectOption(draft.id);
        await expect(
          readRegion.getByRole("button", { name: "New policy", exact: true }),
        ).toHaveCount(0);
        await expect(
          readRegion.getByRole("button", { name: "Save draft", exact: true }),
        ).toHaveCount(0);
        assert.ok(
          await reader.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await reader.screenshot({
          path: resolve("dist/ui-review/web-21-policy-mobile.png"),
          fullPage: true,
        });
      },
    );
  },
);

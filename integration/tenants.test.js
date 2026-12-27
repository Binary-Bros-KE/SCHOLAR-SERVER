import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { postgresFixture } from "./postgres-fixture.js";
import { frontendDir, frontendVite } from "./frontend.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { bootstrapPlatformOperator } from "../src/platform-bootstrap.js";
async function port() {
  const s = createServer();
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  const p = s.address().port;
  await new Promise((r) => s.close(r));
  return p;
}
test(
  "direct tenant creation, slug URLs and tenant isolation",
  { timeout: 180000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar tenant fixture password!";
    await bootstrapPlatformOperator(pool, {
      email: "operator@tenants.test",
      name: "Operator",
      password,
      reason: "Local fixture",
    });
    const adminPort = await port(),
      webPort = await port(),
      adminOrigin = "http://127.0.0.1:" + adminPort,
      webOrigin = "http://127.0.0.1:" + webPort;
    const server = createApp({
      service,
      webOnly: true,
      adminOrigin,
      webOrigin,
      authLimit: 200,
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    const base = "http://127.0.0.1:" + server.address().port;
    async function login(email, surface = "admin", origin = adminOrigin) {
      const r = await fetch(base + "/" + surface + "/auth/login", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(r.status, 200, await r.clone().text());
      const cookie = r.headers.get("set-cookie").split(";")[0];
      const session = await (
        await fetch(base + "/" + surface + "/session", {
          headers: { Cookie: cookie, Origin: origin },
        })
      ).json();
      return { cookie, csrf: session.csrfToken, session };
    }
    const operator = await login("operator@tenants.test");
    async function api(path, body, auth = operator, origin = adminOrigin) {
      return fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: {
          Cookie: auth.cookie,
          Origin: origin,
          "X-Scholar-CSRF": auth.csrf,
          "Content-Type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    const ok = async (r) => {
      assert.equal(r.status, 200, await r.clone().text());
      return r.json();
    };
    const planId = randomUUID();
    await ok(
      await api("/admin/platform/commands", {
        operationId: randomUUID(),
        subjectId: planId,
        action: "plan.create",
        input: {
          name: "Development plan",
          priceMinor: 0,
          currency: "KES",
          intervalMonths: 1,
          active: true,
          version: 0,
          reason: "Fixture plan",
        },
      }),
    );
    const command = (slug = "arobisca") => ({
      operationId: randomUUID(),
      action: "create",
      id: randomUUID(),
      version: 0,
      profile: {
        name: "AROBISCA TRAINING CENTER",
        slug,
        contactEmail: "owner@tenants.test",
        contactPhone: "0700000000",
        ownerName: "Test Owner",
        country: "Kenya",
        timezone: "Africa/Nairobi",
        currency: "KES",
        notes: "Development fixture",
      },
      access: { password, planId, trialDays: 14 },
    });
    const body = command();
    await ok(await api("/admin/tenants/commands", body));
    assert.equal(
      (await ok(await api("/admin/tenants/commands", body))).replayed,
      true,
    );
    assert.equal(
      (
        await api("/admin/tenants/commands", {
          ...body,
          profile: { ...body.profile, name: "Changed" },
        })
      ).status,
      409,
    );
    assert.equal((await api("/admin/tenants/commands", command())).status, 409);
    for (const slug of ["dashboard", "admin", "bad.slug", "-bad", "two"]) {
      if (slug === "two") continue;
      assert.equal(
        (await api("/admin/tenants/commands", command(slug))).status,
        400,
      );
    }
    const otherBody = command("second-school");
    otherBody.profile.name = "Second School";
    otherBody.access.password = "";
    await ok(await api("/admin/tenants/commands", otherBody));
    // Owner activation is gone entirely: there is no handoff table to write to.
    assert.equal(
      (await pool.query("SELECT to_regclass('platform_onboardings') AS t")).rows[0].t,
      null,
    );
    // Each school is owned by its own setup login (same email, separate accounts), as super admin.
    const setupOwners = await pool.query(
      "SELECT DISTINCT u.id FROM memberships m JOIN users u ON u.id=m.user_id JOIN workspace_assignments w ON w.school_id=m.school_id AND w.user_id=m.user_id AND w.workspace='admin' AND w.role='super_admin' WHERE m.role='owner' AND u.email='systeminit@gmail.com' AND u.school_id=m.school_id",
    );
    assert.equal(setupOwners.rowCount, 2);
    const setupLogin = await fetch(base + "/web/auth/login", {
      method: "POST",
      headers: {
        Origin: `http://arobisca.localhost:${webPort}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: "systeminit@gmail.com",
        password: "000000",
      }),
    });
    assert.equal(setupLogin.status, 200, await setupLogin.clone().text());
    const localOrigin = `http://arobisca.localhost:${webPort}`,
      secondOrigin = `http://second-school.localhost:${webPort}`;
    const publicSession = await ok(
      await fetch(base + "/web/session", { headers: { Origin: localOrigin } }),
    );
    assert.equal(publicSession.tenant.name, body.profile.name);
    assert.equal(publicSession.authenticated, false);
    assert.equal(JSON.stringify(publicSession).includes("licence_key"), false);
    const free = command("free-trial-school");
    free.profile.contactEmail = "free-owner@tenants.test";
    free.profile.ownerName = "";
    free.access.planId = null;
    await ok(await api("/admin/tenants/commands", free));
    const freeTenant = await ok(
      await api("/admin/tenants/detail?id=" + free.id),
    );
    assert.equal(freeTenant.plan_name, "Trial");
    assert.equal(freeTenant.billing_status, "trial");
    assert.equal(
      (
        await fetch(base + "/web/session", {
          headers: { Origin: `http://missing-school.localhost:${webPort}` },
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await fetch(base + "/web/session", {
          headers: { Origin: `http://arobisca.attacker.test:${webPort}` },
        })
      ).status,
      403,
    );
    let owner = await login("owner@tenants.test", "web", localOrigin);
    const accessPath = `/web/access?schoolId=${body.id}&workspace=admin&legacy=false`;
    assert.equal((await api(accessPath, null, owner, localOrigin)).status, 200);
    assert.equal(
      (
        await api(
          "/web/subscription/redeem",
          {
            operationId: randomUUID(),
            schoolId: body.id,
            licenceKey: "irrelevant",
          },
          owner,
          localOrigin,
        )
      ).status,
      410,
    );
    assert.equal(owner.session.choices.length, 1);
    assert.equal(owner.session.choices[0].schoolId, body.id);
    const secondSession = await ok(
      await api("/web/session", null, owner, secondOrigin),
    );
    // Each school address keeps its own sign-in, so the first school's login does not carry over
    // to the second school's address: there it is simply signed out, and that school's own
    // sign-in page shows (not "No access yet").
    assert.equal(secondSession.authenticated, false);
    assert.equal(secondSession.choices, undefined);
    // Someone who looks after both schools stays signed in to each at once, in separate tabs.
    const setupOn = async (o) => {
      const r = await fetch(base + "/web/auth/login", {
        method: "POST",
        headers: { Origin: o, "Content-Type": "application/json" },
        body: JSON.stringify({ email: "systeminit@gmail.com", password: "000000" }),
      });
      assert.equal(r.status, 200, await r.clone().text());
      return r.headers.get("set-cookie").split(";")[0];
    };
    const first = await setupOn(localOrigin),
      second = await setupOn(secondOrigin);
    assert.match(first, /^scholar_web_arobisca=/);
    assert.match(second, /^scholar_web_second-school=/);
    const both = [first, second].join("; ");
    for (const [o, id] of [
      [localOrigin, body.id],
      [secondOrigin, otherBody.id],
    ]) {
      const s = await ok(await fetch(base + "/web/session", { headers: { Origin: o, Cookie: both } }));
      assert.deepEqual(
        s.choices.map((c) => c.schoolId),
        [id],
        "each address uses its own school's sign-in",
      );
    }
    assert.equal(
      (
        await api(
          `/web/workspace?schoolId=${otherBody.id}&workspace=admin&legacy=false`,
          null,
          owner,
          localOrigin,
        )
      ).status,
      403,
    );
    assert.equal((await api("/admin/tenants", null, owner)).status, 401);
    const before = await ok(await api("/admin/tenants/detail?id=" + body.id));
    assert.equal(before.billing_status, "trial");
    assert.match(before.licence_key, /^[a-z0-9]{64}$/);
    const otherDetail = await ok(
      await api("/admin/tenants/detail?id=" + otherBody.id),
    );
    assert.notEqual(otherDetail.licence_key, before.licence_key);
    await assert.rejects(
      pool.query(
        "UPDATE tenant_licences SET licence_key=repeat('a',64) WHERE school_id=$1",
        [body.id],
      ),
      /immutable/,
    );
    await assert.rejects(
      pool.query("DELETE FROM tenant_licences WHERE school_id=$1", [body.id]),
      /immutable/,
    );
    await assert.rejects(pool.query("TRUNCATE tenant_licences"), /immutable/);
    const restricted = await pool.connect();
    try {
      await restricted.query("BEGIN");
      await restricted.query("SET LOCAL ROLE scholar_tenant");
      await assert.rejects(
        restricted.query(
          "SELECT licence_key FROM tenant_licences WHERE school_id=$1",
          [body.id],
        ),
        /permission denied/,
      );
    } finally {
      await restricted.query("ROLLBACK");
      restricted.release();
    }
    const update = {
      operationId: randomUUID(),
      action: "update",
      id: body.id,
      version: before.profile_version,
      profile: { ...body.profile, name: "Arobisca College" },
      access: null,
    };
    delete update.profile.slug;
    await ok(await api("/admin/tenants/commands", update));
    assert.equal(
      (await ok(await api("/admin/tenants/detail?id=" + body.id))).licence_key,
      before.licence_key,
    );
    assert.equal(
      (
        await api("/admin/tenants/commands", {
          ...update,
          operationId: randomUUID(),
        })
      ).status,
      409,
    );
    await assert.rejects(
      pool.query("UPDATE schools SET slug='changed-url' WHERE id=$1", [
        body.id,
      ]),
      /cannot be changed/,
    );
    await pool.query(
      "CREATE FUNCTION reject_tenant_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event='tenant.create' THEN RAISE EXCEPTION 'fixture audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_tenant_audit BEFORE INSERT ON platform_audit FOR EACH ROW EXECUTE FUNCTION reject_tenant_audit()",
    );
    const rollback = command("rollback-school");
    rollback.profile.contactEmail = "rollback@tenants.test";
    assert.equal((await api("/admin/tenants/commands", rollback)).status, 500);
    assert.equal(
      (await pool.query("SELECT 1 FROM schools WHERE id=$1", [rollback.id]))
        .rowCount,
      0,
    );
    assert.equal(
      (
        await pool.query("SELECT 1 FROM tenant_licences WHERE school_id=$1", [
          rollback.id,
        ])
      ).rowCount,
      0,
    );
    assert.equal(
      (
        await pool.query("SELECT 1 FROM users WHERE email=$1", [
          rollback.profile.contactEmail,
        ])
      ).rowCount,
      0,
    );
    await pool.query("DROP TRIGGER reject_tenant_audit ON platform_audit");
    await ok(
      await api("/admin/platform/commands", {
        operationId: randomUUID(),
        subjectId: body.id,
        action: "institution.suspend",
        input: { version: 1, reason: "Test blocking" },
      }),
    );
    assert.equal(
      (await api("/web/session", null, owner, localOrigin)).status,
      423,
    );
    assert.equal((await api(accessPath, null, owner, localOrigin)).status, 423);
    await ok(
      await api("/admin/platform/commands", {
        operationId: randomUUID(),
        subjectId: body.id,
        action: "institution.resume",
        input: { version: 2, reason: "Restore test tenant" },
      }),
    );
    assert.equal((await api(accessPath, null, owner, localOrigin)).status, 401);
    owner = await login("owner@tenants.test", "web", localOrigin);
    await pool.query(
      "UPDATE platform_subscriptions SET status='cancelled' WHERE school_id=$1",
      [body.id],
    );
    assert.equal((await api(accessPath, null, owner, localOrigin)).status, 423);
    assert.equal(
      (
        await api(
          `/web/workspace?schoolId=${body.id}&workspace=admin&legacy=false`,
          null,
          owner,
          localOrigin,
        )
      ).status,
      423,
    );
    await pool.query(
      "UPDATE platform_subscriptions SET status='trial' WHERE school_id=$1",
      [body.id],
    );
    assert.equal((await api(accessPath, null, owner, localOrigin)).status, 200);
    await t.test(
      "Tenants modal, profile, mobile list and tenant-specific login",
      { skip: process.env.SCHOLAR_TENANTS_E2E !== "1" },
      async () => {
        async function vite(app, p) {
          const child = spawn(
            process.execPath,
            [
              frontendVite(app),
              "--host",
              "127.0.0.1",
              "--port",
              String(p),
            ],
            {
              cwd: frontendDir(app),
              env: { ...process.env, VITE_API_URL: base },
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
              if ((await fetch("http://127.0.0.1:" + p)).ok) return;
            } catch {}
            if (n === 99 || child.exitCode !== null) throw new Error(output);
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        await vite("ADMIN", adminPort);
        await vite("REACT", webPort);
        const { chromium, expect } = await import("@playwright/test");
        const browser = await chromium.launch({
          channel: "msedge",
          headless: true,
        });
        cleanup.push(() => browser.close());
        const page = await browser.newPage({
          viewport: { width: 1440, height: 1000 },
        });
        await page.goto(adminOrigin);
        await page.getByLabel("Email address").fill("operator@tenants.test");
        await page.getByLabel("Password", { exact: true }).fill(password);
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Tenants", exact: true })
          .click();
        const tenants = page.getByRole("region", {
          name: "Tenants",
          exact: true,
        });
        await expect(
          tenants.getByText("Arobisca College", { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Owner activations", exact: true }),
        ).toHaveCount(0);
        await tenants
          .getByRole("button", { name: "＋ New tenant", exact: true })
          .click();
        const dialog = page.getByRole("dialog");
        await dialog.getByLabel("Tenant name").fill("NOVA TECHNICAL COLLEGE");
        await expect(dialog.getByLabel("Slug")).toHaveValue("nova");
        await dialog.getByLabel("Owner name").fill("Nova Owner");
        await dialog.getByLabel("Contact email").fill("nova@tenants.test");
        await dialog.getByLabel("Plan", { exact: false }).selectOption(planId);
        await dialog.getByLabel("Contact login password (optional)").fill(password);
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await page.screenshot({
          path: resolve("dist/ui-review/tenants-create.png"),
        });
        await dialog
          .getByRole("button", { name: "Create tenant", exact: true })
          .click();
        await expect(dialog).toHaveCount(0);
        await expect(
          tenants.getByRole("heading", {
            name: "NOVA TECHNICAL COLLEGE",
            exact: true,
          }),
        ).toBeVisible();
        const profileHeading = await tenants
          .getByRole("heading", { name: "NOVA TECHNICAL COLLEGE", exact: true })
          .boundingBox();
        assert.ok(
          profileHeading.x >= 292,
          "Tenant profile heading stays in the main content area: " +
            JSON.stringify(profileHeading),
        );
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await page.screenshot({
          path: resolve("dist/ui-review/tenants-profile.png"),
          fullPage: false,
        });
        await tenants
          .getByRole("button", { name: "← Back to tenants", exact: true })
          .click();
        await page.screenshot({
          path: resolve("dist/ui-review/tenants-list.png"),
          fullPage: true,
        });
        await page.setViewportSize({ width: 390, height: 844 });
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await page.screenshot({
          path: resolve("dist/ui-review/tenants-mobile.png"),
          fullPage: true,
        });
        const tenantPage = await browser.newPage();
        await tenantPage.clock.install();
        await tenantPage.goto(`http://nova.localhost:${webPort}`);
        await expect(
          tenantPage.getByRole("heading", {
            name: "Login to NOVA TECHNICAL COLLEGE",
            exact: true,
          }),
        ).toBeVisible();
        await tenantPage.getByLabel("Email address").fill("nova@tenants.test");
        await tenantPage.getByLabel("Password", { exact: true }).fill(password);
        await tenantPage
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await expect(
          tenantPage.getByRole("heading", {
            name: "Welcome back.",
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(
          tenantPage
            .locator("nav[aria-label='Main navigation']")
            .getByRole("button", { name: "Institution", exact: true }),
        ).toBeVisible();
        await tenantPage
          .locator("nav[aria-label='Main navigation']")
          .getByRole("button", { name: "Student List", exact: true })
          .click();
        await expect(
          tenantPage.getByRole("region", { name: "Student statistics" }),
        ).toBeVisible();
        await expect(
          tenantPage.getByText("Redeem institution licence", { exact: true }),
        ).toHaveCount(0);
        await expect(
          tenantPage.getByLabel("Licence key", { exact: true }),
        ).toHaveCount(0);
        await pool.query(
          "UPDATE platform_subscriptions SET status='cancelled' WHERE school_id=(SELECT id FROM schools WHERE slug='nova')",
        );
        await tenantPage.clock.runFor(31000);
        await expect(tenantPage.getByRole("alert")).toContainText(
          "active subscription",
        );
        await expect(
          tenantPage.getByRole("region", { name: "Student statistics" }),
        ).toHaveCount(0);
        await pool.query(
          "UPDATE platform_subscriptions SET status='trial' WHERE school_id=(SELECT id FROM schools WHERE slug='nova')",
        );
        await tenantPage.clock.runFor(31000);
        await expect(
          tenantPage.getByRole("region", { name: "Student statistics" }),
        ).toBeVisible();
      },
    );
  },
);

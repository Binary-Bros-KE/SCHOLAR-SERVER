import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { frontendDir, frontendVite } from "./frontend.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { members } from "./member-fixture.js";
import {
  DEFAULT_APPEARANCE,
  appearanceTheme,
} from "../src/domain/appearance.js";

test("appearance validation rejects CSS injection and unknown fonts", () => {
  for (const theme of [
    { ...DEFAULT_APPEARANCE, primary: "red;display:none" },
    { ...DEFAULT_APPEARANCE, font: "url(https://example.test)" },
    { ...DEFAULT_APPEARANCE, surface: "#fff" },
    { ...DEFAULT_APPEARANCE, extra: true },
  ])
    assert.throws(() => appearanceTheme(theme));
  assert.equal(
    appearanceTheme({ ...DEFAULT_APPEARANCE, primary: "#ABCDEF" }).primary,
    "#abcdef",
  );
});
test(
  "school themes: isolation, role permissions, receipts, concurrency, audit and browser preview",
  { timeout: 180000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar appearance fixture password!";
    const a = await service.provision({
      schoolName: "Appearance A",
      email: "a@appearance.test",
      name: "Owner A",
      password,
    });
    const b = await service.provision({
      schoolName: "Appearance B",
      email: "b@appearance.test",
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
    const owner = await login("a@appearance.test"),
      other = await login("b@appearance.test");
    async function api(
      body = null,
      auth = owner,
      school = a.schoolId,
      workspace = "admin",
      legacy = true,
    ) {
      return fetch(
        base +
          "/web/appearance" +
          (body ? "/commands" : "") +
          "?" +
          new URLSearchParams({
            schoolId: school,
            workspace,
            legacy: String(legacy),
          }),
        {
          method: body ? "POST" : "GET",
          headers: {
            Origin: origin,
            Cookie: auth.cookie,
            "Content-Type": "application/json",
            "X-Scholar-CSRF": auth.csrf,
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
      );
    }
    const cmd = (version = 0, theme = DEFAULT_APPEARANCE) => ({
      operationId: randomUUID(),
      version,
      theme,
    });
    assert.deepEqual((await (await api()).json()).theme, DEFAULT_APPEARANCE);
    assert.equal((await api(null, other)).status, 403);
    const theme = {
      ...DEFAULT_APPEARANCE,
      primary: "#6f4527",
      font: "space-grotesk",
    };
    const c = cmd(0, theme);
    assert.equal((await api(c)).status, 200);
    assert.equal((await (await api(c)).json()).replayed, true);
    assert.equal((await api({ ...c, theme: DEFAULT_APPEARANCE })).status, 409);
    assert.equal((await api(cmd(0))).status, 409);
    assert.deepEqual(
      (await (await api(null, other, b.schoolId)).json()).theme,
      DEFAULT_APPEARANCE,
    );
    const token = (
      await service.login({ email: "a@appearance.test", password })
    ).accessToken;
    async function member(email, workspace, role) {
      const invite = await members(pool).inviteWorkspace(token, a.schoolId, {
        email,
        assignment: { workspace, role, scopeIds: [] },
      });
      await members(pool).acceptInvitation({
        invitationToken: invite.invitationToken,
        name: role,
        password,
      });
      return login(email);
    }
    const accountant = await member(
        "accountant@appearance.test",
        "admin",
        "accountant",
      ),
      tutor = await member("tutor@appearance.test", "tutor", "tutor"),
      admin = await member("admin@appearance.test", "admin", "super_admin");
    for (const [auth, workspace] of [
      [accountant, "admin"],
      [tutor, "tutor"],
    ]) {
      const r = await (
        await api(null, auth, a.schoolId, workspace, false)
      ).json();
      assert.deepEqual(r.theme, theme);
      assert.equal(r.canManage, false);
      assert.equal(
        (await api(cmd(1), auth, a.schoolId, workspace, false)).status,
        403,
      );
    }
    assert.equal(
      (await api(cmd(1, theme), admin, a.schoolId, "admin", false)).status,
      200,
    );
    const concurrent = await Promise.all([
      api(cmd(2, theme)),
      api(cmd(2, DEFAULT_APPEARANCE)),
    ]);
    assert.deepEqual(concurrent.map((x) => x.status).sort(), [200, 409]);
    assert.equal(
      (await api(cmd(3, { ...theme, primary: "url(evil)" }))).status,
      400,
    );
    await pool.query(
      "CREATE FUNCTION appearance_audit_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event='appearance.updated' THEN RAISE EXCEPTION 'audit rejected'; END IF; RETURN NEW; END $$",
    );
    await pool.query(
      "CREATE TRIGGER appearance_audit_fail BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION appearance_audit_fail()",
    );
    const rollback = cmd(3, theme);
    assert.equal((await api(rollback)).status, 500);
    assert.equal((await (await api()).json()).version, 3);
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM appearance_commands WHERE operation_id=$1",
          [rollback.operationId],
        )
      ).rowCount,
      0,
    );
    await pool.query("DROP TRIGGER appearance_audit_fail ON audit_events");
    assert.equal((await api(rollback)).status, 200);
    const slug = (
      await pool.query("SELECT slug FROM schools WHERE id=$1", [a.schoolId])
    ).rows[0].slug;
    assert.deepEqual(
      (await service.tenantResolve(slug)).appearance.theme,
      theme,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM audit_events WHERE school_id=$1 AND event='appearance.updated'",
          [a.schoolId],
        )
      ).rowCount,
      4,
    );
    // Sign-in photo: Super Admin only, real image bytes, public by slug, versions never reused.
    const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(64, 7)]);
    const photo = (image, auth = owner, workspace = "admin", legacy = true) =>
      fetch(
        base +
          "/web/appearance/sign-in-image?" +
          new URLSearchParams({ schoolId: a.schoolId, workspace, legacy: String(legacy) }),
        {
          method: "POST",
          headers: { Origin: origin, Cookie: auth.cookie, "Content-Type": "application/json", "X-Scholar-CSRF": auth.csrf },
          body: JSON.stringify({ operationId: randomUUID(), image }),
        },
      );
    const publicPhoto = (s, v = "") =>
      fetch(base + "/web/public/sign-in-image?" + new URLSearchParams({ school: s, ...(v ? { v } : {}) }));
    assert.equal((await publicPhoto(a.schoolId)).status, 404);
    assert.equal((await (await api()).json()).signInImage, null);
    const pngImage = { contentType: "image/png", data: png.toString("base64") };
    assert.equal((await photo(pngImage, tutor, "tutor", false)).status, 403);
    assert.equal((await photo(pngImage, accountant, "admin", false)).status, 403);
    assert.equal((await photo({ contentType: "image/jpeg", data: pngImage.data })).status, 400);
    assert.equal((await photo({ contentType: "image/svg+xml", data: "PHN2Zz4=" })).status, 400);
    const uploaded = await photo(pngImage);
    assert.equal(uploaded.status, 200);
    const first = (await uploaded.json()).signInImage;
    assert.equal((await (await api()).json()).signInImage, first);
    assert.equal((await service.tenantResolve(slug)).appearance.signInImage, first);
    const served = await publicPhoto(a.schoolId, String(first));
    assert.equal(served.status, 200);
    assert.equal(served.headers.get("content-type"), "image/png");
    assert.match(served.headers.get("cache-control"), /immutable/);
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);
    assert.equal((await publicPhoto(a.schoolId, "999")).headers.get("cache-control"), "no-cache");
    assert.equal((await publicPhoto(b.schoolId)).status, 404);
    assert.equal((await publicPhoto("not-a-school")).status, 400);
    const removed = await photo(null);
    assert.equal((await removed.json()).signInImage, null);
    assert.equal((await publicPhoto(a.schoolId)).status, 404);
    const again = (await (await photo(pngImage)).json()).signInImage;
    assert.ok(again > first, "a new upload gets a new version");
    assert.equal(
      (await pool.query("SELECT 1 FROM audit_events WHERE school_id=$1 AND event='appearance.sign-in-image'", [a.schoolId]))
        .rowCount,
      3,
    );
    // School brand: name, short name and logo from System > Institution, logo served publicly by version.
    assert.equal((await (await api()).json()).brand, null);
    const profile = {
      name: "Appearance A College", shortName: "AppA", abbreviation: "APA",
      location: { address: "", city: "", country: "" }, owner: { name: "", phone: "", email: "" },
      logo: "data:image/png;base64," + png.toString("base64"), favicon: "",
    };
    const saveProfile = await fetch(
      base + "/web/institution/commands?" + new URLSearchParams({ schoolId: a.schoolId, workspace: "admin", legacy: "true" }),
      {
        method: "POST",
        headers: { Origin: origin, Cookie: owner.cookie, "Content-Type": "application/json", "X-Scholar-CSRF": owner.csrf },
        body: JSON.stringify({ operationId: randomUUID(), version: 0, profile }),
      },
    );
    assert.equal(saveProfile.status, 200);
    const brand = (await (await api()).json()).brand;
    assert.deepEqual(brand, { version: 1, name: "Appearance A College", shortName: "AppA", logo: true, favicon: false });
    assert.deepEqual((await service.tenantResolve(slug)).appearance.brand, brand);
    const brandImage = (kind, s = a.schoolId) =>
      fetch(base + "/web/public/brand-image?" + new URLSearchParams({ school: s, kind, v: "1" }));
    const logo = await brandImage("logo");
    assert.equal(logo.status, 200);
    assert.equal(logo.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await logo.arrayBuffer()), png);
    assert.equal((await brandImage("favicon")).status, 404);
    assert.equal((await brandImage("logo", b.schoolId)).status, 404);
    assert.equal((await brandImage("payload")).status, 400);
    await t.test(
      "live preview, reset on navigation, save, fonts, mobile and inherited themes",
      { skip: process.env.SCHOLAR_APPEARANCE_E2E !== "1" },
      async () => {
        const child = spawn(
          process.execPath,
          [
            frontendVite("REACT"),
            "--host",
            "127.0.0.1",
            "--port",
            String(port),
          ],
          {
            cwd: frontendDir("REACT"),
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
            if ((await fetch(origin)).ok) break;
          } catch {}
          if (child.exitCode !== null || n === 99) throw Error(output);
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
          await expect(
            page.getByRole("button", { name: "Dashboard", exact: true }),
          ).toBeVisible();
          return page;
        }
        const page = await pageFor("a@appearance.test");
        await page
          .getByRole("button", { name: "Appearance", exact: true })
          .click();
        const region = page.getByRole("region", { name: "School appearance" });
        await expect(region.getByLabel("Brand color hex value")).toHaveValue(
          "#6f4527",
        );
        await region.getByLabel("Brand color #514373", { exact: true }).click();
        await expect(page.locator(".sidebar")).toHaveCSS(
          "background-color",
          "rgb(26, 21, 37)",
        );
        await page
          .getByRole("button", { name: "Dashboard", exact: true })
          .click();
        await expect(page.locator(".sidebar")).toHaveCSS(
          "background-color",
          "rgb(36, 22, 12)",
        );
        await page
          .getByRole("button", { name: "Appearance", exact: true })
          .click();
        await region.getByLabel("Brand color #514373", { exact: true }).click();
        await region
          .getByRole("button", { name: /^Poppins(?: \(Default\))?$/ })
          .click();
        await region
          .getByRole("button", { name: "Save theme", exact: true })
          .click();
        await expect(region.getByRole("status")).toContainText(
          "School theme saved",
        );
        await page.reload();
        await expect(
          page.getByRole("region", { name: "School appearance" }),
        ).toBeVisible();
        await expect(page.locator(".sidebar")).toHaveCSS(
          "background-color",
          "rgb(26, 21, 37)",
        );
        await expect(page.locator(".nav-item").first()).toHaveCSS(
          "font-family",
          /Poppins/,
        );
        const font = await page.evaluate(async () => {
          await document.fonts.load('400 16px "Poppins"');
          return document.fonts.check('400 16px "Poppins"');
        });
        assert.equal(font, true);
        const inherited = await pageFor("tutor@appearance.test");
        await expect(inherited.locator(".sidebar")).toHaveCSS(
          "background-color",
          "rgb(26, 21, 37)",
        );
        await expect(
          inherited.getByRole("button", { name: "Appearance", exact: true }),
        ).toHaveCount(0);
        const separate = await pageFor("b@appearance.test");
        await expect(separate.locator(".sidebar")).toHaveCSS(
          "background-color",
          "rgb(3, 37, 30)",
        );
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("button", { name: "Toggle navigation" }).click();
        await page
          .getByRole("button", { name: "Appearance", exact: true })
          .click();
        await expect(
          region.getByRole("button", { name: "Save theme", exact: true }),
        ).toBeVisible();
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        await region
          .getByLabel("Cards & lists #1f2937", { exact: true })
          .click();
        await region
          .getByLabel("Page background #111827", { exact: true })
          .click();
        await expect(region.locator(".appearance-panel")).toHaveCSS(
          "background-color",
          "rgb(31, 41, 55)",
        );
        await expect(region.locator(".appearance-panel")).toHaveCSS(
          "color",
          "rgb(255, 255, 255)",
        );
        await page.evaluate(async () => {
          for (const family of [
            "Jost",
            "Inter",
            "Poppins",
            "Manrope",
            "DM Sans",
            "Space Grotesk",
            "Playfair Display",
            "Space Mono",
          ]) {
            const loaded = await document.fonts.load(
              '400 16px "' + family + '"',
            );
            if (!loaded.length) throw Error("Missing bundled font: " + family);
          }
        });
        await page.setViewportSize({ width: 1440, height: 1000 });
        await region
          .getByRole("button", { name: "Reload saved theme" })
          .click();
        await expect(region.getByLabel("Cards & lists hex value")).toHaveValue(
          "#ffffff",
        );
        await mkdir("dist/ui-review", { recursive: true });
        await page.evaluate(() => window.scrollTo(0, 0));
        await expect(
          region.getByRole("button", { name: "Jost", exact: true }),
        ).toHaveCSS("background-color", "rgb(255, 255, 255)");
        await expect(
          region.getByRole("button", { name: /^Poppins(?: \(Default\))?$/ }),
        ).toHaveCSS("color", "rgb(17, 24, 39)");
        await page.screenshot({
          path: "dist/ui-review/appearance-desktop.png",
          fullPage: false,
        });
      },
    );
  },
);

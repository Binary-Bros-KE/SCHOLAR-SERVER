import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { frontendDir, frontendVite } from "./frontend.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { hashToken } from "../src/security.js";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { members } from "./member-fixture.js";

async function freePort() {
  const server = createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  await new Promise((r) => server.close(r));
  return port;
}
test(
  "online browser foundation: cookie sessions, live scoped reads and React",
  { timeout: 240000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    // Intentionally no offline signer: the browser must not depend on one.
    const service = createService(pool),
      password = "Scholar Online Test Password!",
      school = await service.provision({
        schoolName: "Greenfield Institute",
        email: "owner@web.test",
        name: "Evans Administrator",
        password,
      }),
      s = school.schoolId;
    const owner = (await service.login({ email: "owner@web.test", password }))
      .accessToken;
    const year = randomUUID(),
      classA = randomUUID(),
      classB = randomUUID(),
      studentA = randomUUID(),
      studentB = randomUUID();
    const record = (type, id, p) =>
      pool.query(
        "INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) VALUES($1,$2,$3,1,$4)",
        [s, type, id, p],
      );
    await record("academicYear", year, {
      name: "2026",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
      status: "open",
    });
    for (const [id, name] of [
      [classA, "Certificate A"],
      [classB, "Diploma B"],
    ])
      await record("class", id, {
        academicYearId: year,
        name,
        capacity: 40,
        active: true,
      });
    for (const [id, cls, firstName] of [
      [studentA, classA, "Alice"],
      [studentB, classB, "Brian"],
    ]) {
      await record("student", id, {
        admissionNumber:
          firstName === "Alice" ? "SCH-2026-000001" : "SCH-2026-000002",
        firstName,
        lastName: "Learner",
        birthDate: "2002-01-01",
        active: true,
      });
      await record("enrollment", randomUUID(), {
        studentId: id,
        classId: cls,
        academicYearId: year,
        status: "active",
        enrolledOn: "2026-01-01",
        endedOn: null,
      });
    }
    await record("guardian", randomUUID(), {
      name: "PRIVATE GUARDIAN",
      phone: "SECRET PHONE",
      email: "private@guardian.test",
      active: true,
    });
    async function member(email, assignment) {
      const invite = await members(pool).inviteWorkspace(owner, s, {
        email,
        assignment,
      });
      return members(pool).acceptInvitation({
        invitationToken: invite.invitationToken,
        name: email.split("@")[0],
        password,
      });
    }
    const tutor = await member("tutor@web.test", {
      workspace: "tutor",
      role: "tutor",
      scopeIds: [classA],
    });
    await member("student@web.test", {
      workspace: "student",
      role: "student",
      scopeIds: [studentA],
    });
    // Each person has one dashboard: a tutor cannot also hold an admin workspace.
    await assert.rejects(
      service.assignWorkspace(owner, s, tutor.userId, {
        workspace: "admin",
        role: "auditor",
        scopeIds: [],
      }),
      { code: "LOGIN_IS_STAFF" },
    );
    await member("auditor@web.test", {
      workspace: "admin",
      role: "auditor",
      scopeIds: [],
    });
    const webPort = await freePort(),
      origin = `http://127.0.0.1:${webPort}`,
      server = createApp({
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
    const base = `http://127.0.0.1:${server.address().port}`;
    const post = (path, body, headers = {}) =>
      fetch(base + path, {
        method: "POST",
        headers: {
          Origin: origin,
          "Content-Type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      });
    async function login(email) {
      const response = await post("/web/auth/login", { email, password });
      assert.equal(response.status, 200);
      const setCookie = response.headers.get("set-cookie"),
        cookie = setCookie.split(";")[0];
      const session = await (
        await fetch(base + "/web/session", { headers: { Cookie: cookie } })
      ).json();
      return { cookie, setCookie, session };
    }
    const workspace = (
      cookie,
      workspace = "admin",
      legacy = true,
      schoolId = s,
    ) =>
      fetch(
        `${base}/web/workspace?schoolId=${schoolId}&workspace=${workspace}&legacy=${legacy}`,
        { headers: { Cookie: cookie } },
      );
    await t.test(
      "web-only mode exposes no bearer/offline API; cookies are private and origin checks precede login",
      async () => {
        assert.equal(
          (await fetch(base + "/v1/auth/login", { method: "POST" })).status,
          404,
        );
        assert.equal(
          (
            await post(
              "/web/auth/login",
              { email: "owner@web.test", password },
              { Origin: "https://evil.test" },
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await fetch(base + "/web/auth/login", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await post("/web/auth/login", {
              email: "owner@web.test",
              password: "Wrong Password Long Enough!",
            })
          ).status,
          401,
        );
        const auth = await login("owner@web.test");
        assert.match(auth.setCookie, /HttpOnly/);
        assert.match(auth.setCookie, /SameSite=Strict/);
        assert.doesNotMatch(
          JSON.stringify(auth.session),
          /accessToken|deviceToken|offlineGrant/,
        );
        assert.equal(
          (
            await fetch(base + "/web/session", {
              headers: { Cookie: auth.cookie, Origin: "https://evil.test" },
            })
          ).status,
          403,
        );
        assert.equal((await fetch(base + "/web/workspace")).status, 401);
        assert.equal(
          (await workspace("scholar_web=" + owner)).status,
          401,
          "bearer sessions cannot be substituted for browser sessions",
        );
        const rotated = await post(
          "/web/auth/login",
          { email: "owner@web.test", password },
          { Cookie: auth.cookie },
        );
        assert.equal(rotated.status, 200);
        assert.notEqual(
          rotated.headers.get("set-cookie").split(";")[0],
          auth.cookie,
        );
        assert.equal(
          (await workspace(auth.cookie)).status,
          401,
          "sign-in rotates and revokes the previous browser session",
        );
      },
    );
    await t.test(
      "live overview preserves tenant scope and student/tutor privacy without snapshots or devices",
      async () => {
        const a = await login("student@web.test"),
          b = await login("tutor@web.test"),
          admin = await login("owner@web.test");
        const student = await (
            await workspace(a.cookie, "student", false)
          ).json(),
          teacher = await (await workspace(b.cookie, "tutor", false)).json(),
          all = await (await workspace(admin.cookie)).json();
        assert.equal(student.summary.students, 1);
        assert.equal(student.students[0].id, studentA);
        assert.equal(teacher.students[0].id, studentA);
        assert.equal(all.summary.students, 2);
        assert.doesNotMatch(
          JSON.stringify(student),
          /Brian|SECRET PHONE|PRIVATE GUARDIAN/,
        );
        assert.doesNotMatch(
          JSON.stringify(teacher),
          /birthDate|Brian|PRIVATE GUARDIAN/,
        );
        assert.equal((await workspace(a.cookie, "admin", true)).status, 403);
        assert.equal(
          (await workspace(admin.cookie, "admin", true, randomUUID())).status,
          403,
        );
        const auditor = await (
          await workspace((await login("auditor@web.test")).cookie, "admin", false)
        ).json();
        assert.equal(auditor.students.length, 0);
        assert.equal(
          (
            await pool.query(
              "SELECT count(*) FROM devices WHERE school_id=$1",
              [s],
            )
          ).rows[0].count,
          "0",
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*) FROM workspace_snapshots WHERE school_id=$1",
              [s],
            )
          ).rows[0].count,
          "0",
        );
        await pool.query(
          "UPDATE sync_records SET payload=jsonb_set(payload,'{firstName}','\"Alicia\"') WHERE school_id=$1 AND entity_id=$2",
          [s, studentA],
        );
        assert.equal(
          (await (await workspace(a.cookie, "student", false)).json())
            .students[0].firstName,
          "Alicia",
        );
      },
    );
    await t.test(
      "CSRF blocks logout, valid logout revokes cookie, expired and revoked sessions disclose no records",
      async () => {
        let auth = await login("owner@web.test");
        assert.equal(
          (await post("/web/auth/logout", {}, { Cookie: auth.cookie })).status,
          403,
        );
        assert.equal((await workspace(auth.cookie)).status, 200);
        assert.equal(
          (
            await post(
              "/web/auth/logout",
              {},
              { Cookie: auth.cookie, "X-Scholar-CSRF": auth.session.csrfToken },
            )
          ).status,
          204,
        );
        assert.equal((await workspace(auth.cookie)).status, 401);
        auth = await login("owner@web.test");
        await pool.query(
          "UPDATE sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1",
          [hashToken(auth.cookie.split("=")[1])],
        );
        assert.equal((await workspace(auth.cookie)).status, 401);
        auth = await login("tutor@web.test");
        await service.assignWorkspace(owner, s, tutor.userId, {
          workspace: "tutor",
          role: "tutor",
          scopeIds: [],
        });
        assert.equal(
          (await (await workspace(auth.cookie, "tutor", false)).json()).students
            .length,
          0,
        );
        await service.assignWorkspace(owner, s, tutor.userId, {
          workspace: "tutor",
          role: "tutor",
          scopeIds: [classA],
        });
      },
    );
    await t.test(
      "React sign-in, responsive shell, role switching, reload, network failure and logout in a real browser",
      { skip: process.env.SCHOLAR_WEB_E2E !== "1" },
      async () => {
        const child = spawn(
          process.execPath,
          [
            frontendVite("REACT"),
            "--host",
            "127.0.0.1",
            "--port",
            String(webPort),
          ],
          {
            cwd: frontendDir("REACT"),
            env: { ...process.env, VITE_API_URL: base },
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let output = "";
        child.stdout.on("data", (c) => (output += c));
        child.stderr.on("data", (c) => (output += c));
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
          if (child.exitCode !== null) throw new Error(output);
          if (n === 99) throw new Error("Vite did not start: " + output);
          await new Promise((r) => setTimeout(r, 100));
        }
        const { chromium, expect } = await import("@playwright/test");
        const browser = await chromium.launch({
          channel: "msedge",
          headless: true,
        });
        cleanup.push(() => browser.close());
        const context = await browser.newContext(),
          page = await context.newPage(),
          errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.setViewportSize({ width: 1440, height: 1000 });
        const evidence = resolve("dist/ui-review");
        await mkdir(evidence, { recursive: true });
        await page.goto(origin);
        await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
        assert.equal(await page.locator("aside").count(), 0);
        await page.screenshot({ path: resolve(evidence, "web-01-signin.png"), fullPage: true });
        const signIn = async (p, email) => {
          await p.getByLabel("Email address").fill(email);
          await p.getByLabel("Password", { exact: true }).fill(password);
          await p.getByRole("button", { name: "Sign in", exact: true }).click();
        };
        const nav = (p) => p.locator("nav[aria-label='Main navigation']");
        const greeting = /^Good (morning|afternoon|evening)$/;
        await signIn(page, "owner@web.test");
        await expect(page.getByRole("heading", { name: greeting })).toBeVisible();
        await page.screenshot({ path: resolve(evidence, "web-01-overview.png"), fullPage: true });
        // The session lives only in an HttpOnly cookie: page script and storage never see it.
        const stored = await page.evaluate(() => ({
          values: [...Object.values(localStorage), ...Object.values(sessionStorage)].join(" "),
          cookies: document.cookie,
        }));
        assert.equal(stored.cookies, "");
        assert.doesNotMatch(stored.values, /csrf|token|session/i);
        // The only service worker is the push one (sw.js), and it caches nothing.
        const offline = await page.evaluate(async () => ({
          workers: (await navigator.serviceWorker.getRegistrations()).map((r) =>
            new URL((r.installing || r.waiting || r.active).scriptURL).pathname,
          ),
          caches: await caches.keys(),
        }));
        assert.ok(offline.workers.every((w) => w === "/sw.js"), offline.workers.join());
        assert.deepEqual(offline.caches, []);
        await page.reload();
        await expect(page.getByRole("heading", { name: greeting })).toBeVisible();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("button", { name: "Toggle navigation" }).click();
        await nav(page).getByRole("button", { name: "Student List", exact: true }).click();
        await expect(page.getByText("Brian Learner").first()).toBeVisible();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await page.screenshot({ path: resolve(evidence, "web-01-mobile.png"), animations: "disabled", fullPage: true });
        await context.setOffline(true);
        await page.reload().catch(() => {});
        await context.setOffline(false);
        await page.reload();
        await expect(page.getByText("Brian Learner").first()).toBeVisible();
        // Signing out in one tab signs out the others.
        const otherTab = await context.newPage();
        await otherTab.goto(origin);
        // A new tab reopens the page last viewed.
        await expect(otherTab.getByText("Brian Learner").first()).toBeVisible();
        await page.getByRole("button", { name: "Toggle navigation" }).click();
        await page.getByRole("button", { name: "Sign out", exact: true }).click();
        await expect(page.getByRole("heading", { name: "Welcome back." })).toBeVisible();
        await expect(otherTab.getByRole("heading", { name: "Welcome back." })).toBeVisible();
        await otherTab.close();
        await page.setViewportSize({ width: 1440, height: 1000 });
        // Tutors land on their own dashboard: no admin pages, no workspace choice.
        await signIn(page, "tutor@web.test");
        await expect(nav(page).getByRole("button", { name: "My cohorts", exact: true })).toBeVisible();
        assert.equal(await nav(page).getByRole("button", { name: "Student List", exact: true }).count(), 0);
        assert.equal(await page.getByRole("button", { name: "Switch workspace" }).count(), 0);
        await page.getByRole("button", { name: "Sign out", exact: true }).click();
        // An auditor sees the read-only oversight pages, not admissions or settings.
        await signIn(page, "auditor@web.test");
        await expect(nav(page).getByRole("button", { name: "Reports", exact: true })).toBeVisible();
        assert.equal(await nav(page).getByRole("button", { name: "Admissions", exact: true }).count(), 0);
        assert.equal(await nav(page).getByRole("button", { name: "Institution", exact: true }).count(), 0);
        assert.deepEqual(errors, []);
        await context.close();
        // A student sees only their own dashboard.
        const studentContext = await browser.newContext();
        const studentPage = await studentContext.newPage();
        await studentPage.goto(origin);
        await signIn(studentPage, "student@web.test");
        await expect(studentPage.getByRole("heading", { name: "Hello, Alicia" })).toBeVisible();
        assert.equal(await studentPage.getByText("Brian Learner").count(), 0);
        assert.equal(await nav(studentPage).getByRole("button", { name: "Student List", exact: true }).count(), 0);
        await studentContext.close();
      },
    );
  },
);

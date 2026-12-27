import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { frontendDir, frontendVite } from "./frontend.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { outboxToken } from "./outbox-fixture.js";
import { members } from "./member-fixture.js";
test(
  "web administration enforces tenant boundaries, identities and audited commands",
  { timeout: 300000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const securityKey = randomBytes(32),
      service = createService(pool, { securityKey }),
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
    // Logins are created ready to use (an existing email keeps its own password), then linked
    // to the employee through /web/people. Returns the HTTP-like status of the first failing step.
    const grant = async (auth, school, employeeId, email, assignment, name, pw = password) => {
      let userId;
      try {
        const m = members(pool);
        userId = (
          await m.acceptInvitation({
            ...(await m.inviteWorkspace(null, school, { email, assignment })),
            name,
            password: pw,
          })
        ).userId;
      } catch (e) {
        return { status: e.status ?? 500 };
      }
      const d = await get(auth, school, employeeId);
      return call(auth, school, "account.link", employeeId, {
        version: d.employee.version,
        reason: "Link login",
        userId,
      });
    };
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
    const call = (
      auth,
      school,
      action,
      subjectId,
      input,
      operationId = randomUUID(),
      extra = {},
    ) =>
      api(auth, school, "/web/people/commands", {
        body: { operationId, action, subjectId, input },
        ...extra,
      });
    const get = async (auth, school, id, extra = {}) => {
      const r = await api(auth, school, "/web/people/employee/" + id, extra);
      assert.equal(r.status, 200);
      return r.json();
    };
    const dept = randomUUID();
    assert.equal(
      (
        await call(ownerA, a.schoolId, "department.create", dept, {
          name: "Administration",
        })
      ).status,
      200,
    );
    const employeeInput = {
      employeeNumber: "EMP-001",
      firstName: "Amina",
      lastName: "Otieno",
      email: "amina@admin.test",
      phone: null,
      departmentId: dept,
      position: "Registrar",
      startDate: "2026-01-01",
      effectiveOn: "2026-01-01",
      reason: "Initial appointment",
    };
    async function createEmployee(auth, school, input) {
      const id = randomUUID(),
        r = await call(auth, school, "employee.create", id, input);
      assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
      return id;
    }
    let id;
    await t.test(
      "employee creation is idempotent and forged tenant IDs or foreign references fail",
      async () => {
        id = randomUUID();
        const op = randomUUID(),
          r = await call(
            ownerA,
            a.schoolId,
            "employee.create",
            id,
            employeeInput,
            op,
          );
        assert.equal(r.status, 200);
        assert.equal(
          (
            await call(
              ownerA,
              a.schoolId,
              "employee.create",
              id,
              employeeInput,
              op,
            )
          ).status,
          200,
        );
        assert.equal(
          (await api(ownerB, a.schoolId, "/web/people")).status,
          403,
        );
        assert.equal(
          (await api(ownerB, b.schoolId, "/web/people/employee/" + id)).status,
          404,
        );
        assert.equal(
          (
            await call(ownerB, b.schoolId, "employee.create", randomUUID(), {
              ...employeeInput,
              departmentId: dept,
            })
          ).status,
          400,
        );
        assert.equal(
          (
            await call(ownerB, b.schoolId, "employee.status", id, {
              version: 1,
              status: "active",
              effectiveOn: "2026-01-01",
              reason: "Forged tenant",
            })
          ).status,
          404,
        );
        assert.equal(
          (await get(ownerA, a.schoolId, id)).employee.status,
          "draft",
        );
        assert.equal(
          (
            await call(ownerA, a.schoolId, "employee.status", id, {
              version: 1,
              status: "active",
              effectiveOn: "2026-01-01",
              reason: "Approved",
            })
          ).status,
          200,
        );
      },
    );
    await t.test(
      "a linked login works at once, Super Admin authorizes without a device, other roles cannot elevate",
      async () => {
        const superAdmin = { workspace: "admin", role: "super_admin", scopeIds: [] };
        assert.equal(
          (await grant(ownerA, a.schoolId, id, "amina@admin.test", superAdmin, "Amina Otieno")).status,
          200,
        );
        // The invitation commands no longer exist.
        const d = await get(ownerA, a.schoolId, id);
        assert.equal(
          (
            await call(ownerA, a.schoolId, "account.invite", id, {
              version: d.employee.version,
              reason: "Old flow",
              email: "amina@admin.test",
              assignment: superAdmin,
            })
          ).status,
          400,
        );
        const admin = await login("amina@admin.test");
        assert.equal(
          (await api(admin, a.schoolId, "/web/people", { legacy: false }))
            .status,
          200,
        );
        assert.equal(
          (await api(admin, a.schoolId, "/web/people", { legacy: true }))
            .status,
          403,
        );
        assert.equal(
          (await api(admin, b.schoolId, "/web/people", { legacy: false }))
            .status,
          403,
        );
        const target = await get(ownerA, a.schoolId, id);
        assert.equal(
          (
            await call(ownerA, a.schoolId, "assignment.set", id, {
              version: target.employee.version,
              reason: "Limit role",
              assignment: {
                workspace: "admin",
                role: "reception",
                scopeIds: [],
              },
            })
          ).status,
          200,
        );
        assert.equal(
          (await api(admin, a.schoolId, "/web/people", { legacy: false }))
            .status,
          403,
        );
      },
    );
    await t.test(
      "one identity can join two tenants; institution suspension and recovery never override the other",
      async () => {
        const dB = randomUUID();
        await call(ownerB, b.schoolId, "department.create", dB, {
          name: "Administration",
        });
        const idB = await createEmployee(ownerB, b.schoolId, {
          ...employeeInput,
          departmentId: dB,
        });
        let d = await get(ownerB, b.schoolId, idB);
        await call(ownerB, b.schoolId, "employee.status", idB, {
          version: d.employee.version,
          status: "active",
          effectiveOn: "2026-01-01",
          reason: "Approved",
        });
        d = await get(ownerB, b.schoolId, idB);
        const registrar = { workspace: "admin", role: "registrar", scopeIds: [] };
        assert.equal(
          (
            await grant(ownerB, b.schoolId, idB, "amina@admin.test", registrar, "Same identity", "Different Password Fails!")
          ).status,
          401,
        );
        assert.equal(
          (await grant(ownerB, b.schoolId, idB, "amina@admin.test", registrar, "Same identity")).status,
          200,
        );
        const shared = await login("amina@admin.test");
        assert.equal(
          new Set(shared.session.choices.map((c) => c.schoolId)).size,
          2,
        );
        const recovery = await api(ownerA, a.schoolId, "/web/people/recovery", {
          body: { email: "amina@admin.test", reason: "Requested reset" },
        });
        assert.equal(recovery.status, 403);
        assert.equal(
          (await recovery.json()).error,
          "SHARED_IDENTITY_RECOVERY_REQUIRES_OPERATOR",
        );
        d = await get(ownerA, a.schoolId, id);
        await call(ownerA, a.schoolId, "account.status", id, {
          version: d.employee.version,
          reason: "Institution A access suspended",
          active: false,
        });
        assert.equal(
          (await api(shared, a.schoolId, "/web/workspace", { legacy: false }))
            .status,
          403,
        );
        assert.equal(
          (await api(shared, b.schoolId, "/web/workspace", { legacy: false }))
            .status,
          200,
        );
        // A suspended membership elsewhere still makes this a shared identity.
        const suspendedElsewhere = await api(
          ownerB,
          b.schoolId,
          "/web/people/recovery",
          { body: { email: "amina@admin.test", reason: "Requested reset" } },
        );
        assert.equal(suspendedElsewhere.status, 403);
        assert.equal(
          (await suspendedElsewhere.json()).error,
          "SHARED_IDENTITY_RECOVERY_REQUIRES_OPERATOR",
        );
      },
    );
    await t.test(
      "recovery token is single-use and revokes browser sessions without disclosing other tenants",
      async () => {
        const idC = await createEmployee(ownerA, a.schoolId, {
          ...employeeInput,
          employeeNumber: "EMP-002",
          email: "single@admin.test",
          firstName: "Single",
        });
        let d = await get(ownerA, a.schoolId, idC);
        await call(ownerA, a.schoolId, "employee.status", idC, {
          version: d.employee.version,
          status: "active",
          effectiveOn: "2026-01-01",
          reason: "Approved",
        });
        await grant(
          ownerA,
          a.schoolId,
          idC,
          "single@admin.test",
          { workspace: "admin", role: "auditor", scopeIds: [] },
          "Single User",
        );
        const auth = await login("single@admin.test");
        const r = await api(ownerA, a.schoolId, "/web/people/recovery", {
          body: { email: "single@admin.test", reason: "Identity confirmed" },
        });
        assert.equal(r.status, 200);
        const issued = await r.json();
        assert.equal(issued.delivery, "queued");
        assert.equal(issued.recoveryToken, undefined);
        const token = await outboxToken(
          pool,
          securityKey,
          "single@admin.test",
          "password-recovery",
        );
        assert.ok(!JSON.stringify(issued).includes(token));
        assert.equal(
          (
            await publicPost("/web/auth/recover", {
              recoveryToken: token,
              password,
            })
          ).status,
          200,
        );
        assert.equal(
          (
            await publicPost("/web/auth/recover", {
              recoveryToken: token,
              password,
            })
          ).status,
          409,
        );
        assert.equal(
          (await api(auth, a.schoolId, "/web/workspace", { legacy: false }))
            .status,
          401,
        );
      },
    );
    await t.test(
      "search and cursor pagination remain tenant-scoped",
      async () => {
        for (let n = 0; n < 28; n++)
          await pool.query(
            "INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) VALUES($1,'student',$2,1,$3)",
            [
              a.schoolId,
              randomUUID(),
              {
                firstName: "Paged",
                lastName: "Student " + n,
                admissionNumber: "PAGE-" + n,
                active: true,
                birthDate: null,
              },
            ],
          );
        const page1 = await (
          await api(ownerA, a.schoolId, "/web/records", {
            query: { type: "student", search: "Paged" },
          })
        ).json();
        assert.equal(page1.records.length, 25);
        assert.ok(page1.next);
        const page2 = await (
          await api(ownerA, a.schoolId, "/web/records", {
            query: { type: "student", after: page1.next, search: "Paged" },
          })
        ).json();
        assert.equal(page2.records.length, 3);
        assert.equal(
          new Set([...page1.records, ...page2.records].map((r) => r.id)).size,
          28,
        );
        assert.equal(
          (
            await (
              await api(ownerB, b.schoolId, "/web/records", {
                query: { type: "student", search: "Paged" },
              })
            ).json()
          ).records.length,
          0,
        );
        assert.equal(
          (
            await api(ownerB, a.schoolId, "/web/records", {
              query: { type: "student" },
            })
          ).status,
          403,
        );
      },
    );
    await t.test(
      "real browser creates and activates employment and redeems an invitation",
      { skip: process.env.SCHOLAR_WEB_ADMIN_E2E !== "1" },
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
          if (child.exitCode !== null || n === 99) throw new Error(output);
          await new Promise((r) => setTimeout(r, 100));
        }
        const { chromium, expect } = await import("@playwright/test"),
          browser = await chromium.launch({
            channel: "msedge",
            headless: true,
          });
        cleanup.push(() => browser.close());
        const page = await browser.newPage({
            viewport: { width: 1440, height: 1050 },
          }),
          errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        await page.goto(origin);
        await page.getByLabel("Email address").fill("owner-a@admin.test");
        await page.getByLabel("Password", { exact: true }).fill(password);
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Employees", exact: true })
          .click();
        // Employees are added in one form; "Can access system" gives them a sign-in straight away.
        const employeeForm = page.locator("dialog.employee-form-dialog");
        await page
          .getByRole("button", { name: "+ Add employee", exact: true })
          .click();
        await employeeForm.getByLabel(/^First name/).fill("Faith");
        await employeeForm.getByLabel(/^Last name/).fill("Wanjiku");
        await employeeForm.getByLabel(/^Email address/).fill("faith@admin.test");
        await employeeForm.getByLabel(/^Department/).selectOption(dept);
        await employeeForm.getByLabel(/^Job title/).fill("Tutor");
        await employeeForm.getByLabel(/^Employee number/).fill("EMP-UI");
        await employeeForm.getByLabel(/Can access system/).check();
        await employeeForm.getByLabel(/^Role/).selectOption({ label: "Tutor" });
        await employeeForm.getByLabel(/^Password/).fill(password);
        await employeeForm.getByLabel(/^Confirm password/).fill(password);
        await employeeForm
          .getByRole("button", { name: "Add employee", exact: true })
          .click();
        const faithRow = page
          .locator(".application-table tbody tr")
          .filter({ hasText: "Faith Wanjiku" });
        await expect(faithRow).toBeVisible();
        await expect(faithRow).toContainText("Tutor");
        const evidence = resolve("dist/ui-review");
        await mkdir(evidence, { recursive: true });
        await page.screenshot({
          path: resolve(evidence, "web-02-employee.png"),
          fullPage: true,
        });
        await pool.query(
          "UPDATE school_sessions SET revoked_at=now() WHERE school_id=$1 AND session_id IN (SELECT id FROM sessions WHERE user_id=$2)",
          [a.schoolId, a.ownerId],
        );
        await page
          .getByRole("button", { name: /^Terminated/ })
          .click();
        await expect(
          page.getByRole("heading", { name: "Welcome back." }),
        ).toBeVisible();
        assert.equal(
          await page.getByText("Faith Wanjiku", { exact: true }).count(),
          0,
        );
        await pool.query(
          "UPDATE school_sessions SET revoked_at=NULL WHERE school_id=$1 AND session_id IN (SELECT id FROM sessions WHERE user_id=$2)",
          [a.schoolId, a.ownerId],
        );
        // The new employee signs in with the email and password set for them.
        const invitePage = await browser.newPage({
          viewport: { width: 390, height: 844 },
        });
        await invitePage.goto(origin);
        await invitePage.getByLabel("Email address").fill("faith@admin.test");
        await invitePage.getByLabel("Password", { exact: true }).fill(password);
        await invitePage
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await expect(
          invitePage.getByRole("heading", { name: "Welcome back." }),
        ).toHaveCount(0);
        await invitePage.screenshot({
          path: resolve(evidence, "web-02-activation-mobile.png"),
          fullPage: true,
        });
        await pool.query(
          "UPDATE memberships SET active=true WHERE school_id=$1 AND user_id=(SELECT id FROM users WHERE email=$2)",
          [a.schoolId, "amina@admin.test"],
        );
        const tenantPage = await browser.newPage();
        await tenantPage.goto(origin);
        await tenantPage.getByLabel("Email address").fill("amina@admin.test");
        await tenantPage.getByLabel("Password", { exact: true }).fill(password);
        await tenantPage
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        // Someone in two institutions opens one straight away, with no chooser; the address
        // names the institution (#school/workspace/scoped), and each has its own role.
        const tenantNav = tenantPage.locator("nav[aria-label='Main navigation']");
        await expect(tenantNav).toBeVisible();
        const openSchool = async (schoolId) => {
          await tenantPage.goto("about:blank");
          await tenantPage.goto(`${origin}/#${encodeURIComponent(`${schoolId}/admin/scoped`)}`);
          await expect(tenantNav.getByRole("button", { name: "Students", exact: true })).toBeVisible();
        };
        // By now Amina is reception in A and a registrar in B.
        await openSchool(a.schoolId);
        await expect(tenantPage.getByText("Here is how Institution A is doing")).toBeVisible();
        assert.equal(await tenantNav.getByRole("button", { name: "Admissions", exact: true }).count(), 0);
        await openSchool(b.schoolId);
        await expect(tenantNav.getByRole("button", { name: "Admissions", exact: true })).toBeVisible();
        assert.equal(await tenantNav.getByRole("button", { name: "Employees", exact: true }).count(), 0);
        await tenantPage.screenshot({
          path: resolve(evidence, "web-02-tenant-switch.png"),
          fullPage: true,
        });
        await tenantPage.close();
        assert.deepEqual(errors, []);
        await invitePage.close();
        await page.close();
      },
    );
  },
);

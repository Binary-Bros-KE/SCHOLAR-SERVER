import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { outboxToken } from "./outbox-fixture.js";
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
    let id, invitation;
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
      "browser invitations activate once, Super Admin authorizes without a device, other roles cannot elevate",
      async () => {
        const d = await get(ownerA, a.schoolId, id);
        const r = await call(ownerA, a.schoolId, "account.invite", id, {
          version: d.employee.version,
          reason: "Grant administration",
          email: "amina@admin.test",
          assignment: { workspace: "admin", role: "super_admin", scopeIds: [] },
        });
        assert.equal(r.status, 200);
        invitation = (await r.json()).invitationToken;
        assert.equal(
          (
            await publicPost("/web/auth/activate", {
              invitationToken: invitation,
              name: "Amina Otieno",
              password,
            })
          ).status,
          200,
        );
        assert.equal(
          (
            await publicPost("/web/auth/activate", {
              invitationToken: invitation,
              name: "Amina",
              password,
            })
          ).status,
          409,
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
        const r = await call(ownerB, b.schoolId, "account.invite", idB, {
          version: d.employee.version,
          reason: "Join institution B",
          email: "amina@admin.test",
          assignment: { workspace: "admin", role: "registrar", scopeIds: [] },
        });
        const token = (await r.json()).invitationToken;
        assert.equal(
          (
            await publicPost("/web/auth/activate", {
              invitationToken: token,
              name: "Same identity",
              password: "Different Password Fails!",
            })
          ).status,
          401,
        );
        assert.equal(
          (
            await publicPost("/web/auth/activate", {
              invitationToken: token,
              name: "Same identity",
              password,
            })
          ).status,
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
        d = await get(ownerA, a.schoolId, idC);
        const invite = await call(ownerA, a.schoolId, "account.invite", idC, {
          version: d.employee.version,
          reason: "Access",
          email: "single@admin.test",
          assignment: { workspace: "admin", role: "auditor", scopeIds: [] },
        });
        await publicPost("/web/auth/activate", {
          invitationToken: (await invite.json()).invitationToken,
          name: "Single User",
          password,
        });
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
        await page
          .getByRole("button", { name: "Create employee", exact: true })
          .click();
        await page
          .getByLabel("Employee number", { exact: true })
          .fill("EMP-UI");
        await page.getByLabel("First name", { exact: true }).fill("Faith");
        await page.getByLabel("Last name", { exact: true }).fill("Wanjiku");
        await page
          .getByLabel("Email", { exact: true })
          .fill("faith@admin.test");
        await page.getByLabel("Department", { exact: true }).selectOption(dept);
        await page.getByLabel("Job title", { exact: true }).fill("Tutor");
        await page
          .getByLabel("Reason", { exact: true })
          .fill("New appointment");
        await page
          .getByRole("button", { name: "Confirm change", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Open Faith" }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Open Faith" }).click();
        await page
          .getByRole("button", { name: "Activate employment", exact: true })
          .click();
        await page
          .getByLabel("Reason", { exact: true })
          .fill("Appointment verified");
        await page
          .getByRole("button", { name: "Confirm change", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Invite employee", exact: true }),
        ).toBeEnabled();
        await page
          .getByRole("button", { name: "Invite employee", exact: true })
          .click();
        await page
          .getByLabel("Workspace role", { exact: true })
          .selectOption("tutor");
        await page
          .getByLabel("Reason", { exact: true })
          .fill("Tutor access approved");
        await page
          .getByRole("button", { name: "Confirm change", exact: true })
          .click();
        await expect(page.locator(".handoff code")).toBeVisible();
        const token = await page.locator(".handoff code").innerText();
        const evidence = resolve("dist/ui-review");
        await mkdir(evidence, { recursive: true });
        await page.getByRole("button", { name: "Dismiss token" }).click();
        await page.screenshot({
          path: resolve(evidence, "web-02-employee.png"),
          fullPage: true,
        });
        await pool.query(
          "UPDATE school_sessions SET revoked_at=now() WHERE school_id=$1 AND session_id IN (SELECT id FROM sessions WHERE user_id=$2)",
          [a.schoolId, a.ownerId],
        );
        await page
          .getByRole("button", { name: "Refresh employee", exact: true })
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
        const invitePage = await browser.newPage({
          viewport: { width: 390, height: 844 },
        });
        await invitePage.goto(origin);
        await invitePage
          .getByRole("button", { name: "Activate account", exact: true })
          .click();
        const form = invitePage.getByRole("form", {
          name: "Activate account",
          exact: true,
        });
        await form.getByLabel("Activation token").fill(token);
        await form.getByLabel("Your name").fill("Faith Wanjiku");
        await form.getByLabel("Existing or new password").fill(password);
        await form
          .getByRole("button", { name: "Activate invitation", exact: true })
          .click();
        await expect(
          invitePage.getByText(
            "Account activated. Sign in above with the invited email and your password.",
          ),
        ).toBeVisible();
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
        await tenantPage
          .locator(".choice-card")
          .filter({ hasText: "Institution A" })
          .click();
        await expect(tenantPage.locator(".institution strong")).toHaveText(
          "Institution A",
        );
        await tenantPage
          .getByRole("button", { name: "Switch workspace", exact: true })
          .click();
        await tenantPage
          .locator(".choice-card")
          .filter({ hasText: "Institution B" })
          .click();
        await expect(tenantPage.locator(".institution strong")).toHaveText(
          "Institution B",
        );
        assert.equal(
          await tenantPage
            .getByRole("button", { name: "Employees", exact: true })
            .count(),
          0,
        );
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

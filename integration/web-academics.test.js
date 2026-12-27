import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { frontendDir, frontendVite } from "./frontend.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { members } from "./member-fixture.js";
test(
  "browser academics and admissions preserve tenant isolation and authoritative conversion",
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
    const s = a.schoolId,
      ids = Object.fromEntries(
        [
          "campus",
          "department",
          "program",
          "unit",
          "curriculum",
          "year",
          "period",
          "intake",
          "cohort",
        ].map((k) => [k, randomUUID()]),
      );
    const call = (
      auth,
      school,
      module,
      action,
      subjectId,
      input,
      options = {},
    ) =>
      api(auth, school, "/web/" + module + "/commands", {
        body: { operationId: randomUUID(), subjectId, action, input },
        ...options,
      });
    async function ok(response) {
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    }
    const academic = (action, id, input) =>
      call(ownerA, s, "academics", action, id, input);
    const draftProgram = {
      code: "DICT",
      name: "Diploma in ICT",
      departmentId: ids.department,
      awardType: "diploma",
      mode: "full_time",
      status: "draft",
    };
    const curriculum = {
      programId: ids.program,
      versionNumber: 1,
      name: "ICT curriculum",
      semesterCount: 2,
      units: [
        {
          unitId: ids.unit,
          semester: 1,
          creditHundredths: 300,
          requirement: "required",
          electiveGroup: null,
          prerequisiteIds: [],
        },
      ],
      status: "draft",
    };
    const year = new Date().getUTCFullYear(),
      start = `${year}-01-01`,
      end = `${year}-12-31`;
    const payloads = {
      campus: { code: "MAIN", name: "Main campus", status: "active" },
      department: {
        code: "ICT",
        name: "Computing",
        employeeDepartmentId: null,
        status: "active",
      },
      program: draftProgram,
      unit: {
        code: "ICT101",
        name: "Foundations",
        departmentId: ids.department,
        contactHours: 30,
        status: "active",
      },
      curriculum,
      year: {
        name: String(year),
        startDate: start,
        endDate: end,
        status: "open",
      },
      period: {
        yearId: ids.year,
        name: "Semester 1",
        kind: "semester",
        ordinal: 1,
        startDate: start,
        endDate: end,
        registrationStart: null,
        registrationEnd: null,
        teachingStart: null,
        teachingEnd: null,
        examStart: null,
        examEnd: null,
        status: "open",
      },
    };
    await t.test(
      "browser owner authors and publishes valid academic dependencies without desktop credentials",
      async () => {
        for (const [kind, payload] of Object.entries(payloads))
          await ok(await academic("create", ids[kind], { kind, payload }));
        await ok(
          await academic("update", ids.curriculum, {
            kind: "curriculum",
            payload: { ...curriculum, status: "published" },
            version: 1,
          }),
        );
        await ok(
          await academic("update", ids.program, {
            kind: "program",
            payload: { ...draftProgram, status: "active" },
            version: 1,
          }),
        );
        assert.equal(
          (
            await academic("update", ids.curriculum, {
              kind: "curriculum",
              payload: {
                ...curriculum,
                status: "published",
                name: "Changed contents",
              },
              version: 2,
            })
          ).status,
          400,
        );
        assert.equal(
          (
            await academic("update", ids.program, {
              kind: "program",
              payload: draftProgram,
              version: 1,
            })
          ).status,
          409,
        );
        const intake = {
          code: "CURRENT",
          name: "Current intake",
          programId: ids.program,
          curriculumId: ids.curriculum,
          entryPeriodId: ids.period,
          campusId: ids.campus,
          startDate: start,
          admissionsOpen: null,
          admissionsClose: null,
          status: "open",
        };
        await ok(
          await academic("create", ids.intake, {
            kind: "intake",
            payload: intake,
          }),
        );
        await ok(
          await academic("create", ids.cohort, {
            kind: "cohort",
            payload: {
              code: "A",
              name: "Cohort A",
              intakeId: ids.intake,
              capacity: 20,
              status: "active",
            },
          }),
        );
        const catalog = await ok(await api(ownerA, s, "/web/academics"));
        assert.equal(catalog.records.length, 9);
        assert.equal((await api(ownerB, s, "/web/academics")).status, 403);
        assert.equal((await api(ownerB, s, "/web/admissions")).status, 403);
        assert.equal(
          (await api(ownerA, s, "/web/academics", { query: { revision: "0" } }))
            .status,
          409,
        );
        assert.equal(
          (
            await call(
              ownerB,
              b.schoolId,
              "academics",
              "create",
              randomUUID(),
              { kind: "program", payload: draftProgram },
            )
          ).status,
          400,
        );
        const foreign = await call(
          ownerB,
          b.schoolId,
          "admissions",
          "create",
          randomUUID(),
          {
            applicant: {
              firstName: "Foreign",
              lastName: "Applicant",
              birthDate: null,
              email: null,
              phone: null,
              intakeId: ids.intake,
              cohortId: null,
            },
            initialState: "draft",
          },
        );
        assert.notEqual(foreign.status, 200);
      },
    );
    const ownerToken = (
      await service.login({ email: "owner-a@admin.test", password })
    ).accessToken;
    let registrar, scopedAdmin;
    const applicant = {
      firstName: "Amina",
      lastName: "Otieno",
      birthDate: "2000-01-01",
      email: "applicant@academic.test",
      phone: null,
      intakeId: ids.intake,
      cohortId: ids.cohort,
    };
    let admitted;
    await t.test(
      "real responsive browser saves an academic record and application; uncertain responses replay once",
      { skip: process.env.SCHOLAR_WEB_ACADEMICS_E2E !== "1" },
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
          .getByRole("button", { name: "Student journey", exact: true })
          .click();
        const journeyPanel = page.getByRole("region", {
          name: "Student journey",
          exact: true,
        });
        await journeyPanel
          .getByRole("row")
          .filter({ hasText: admitted.payload.reference })
          .getByRole("button", { name: "Follow journey" })
          .click();
        await expect(
          journeyPanel.getByText("Application: admitted.", { exact: true }),
        ).toBeVisible();
        await journeyPanel
          .getByRole("button", { name: "Review application", exact: true })
          .click();
        await expect(
          page.getByRole("heading", { name: "Amina Otieno", exact: true }),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Institution setup", exact: true })
          .click();
        const setup = page.getByRole("region", {
          name: "Institution setup",
          exact: true,
        });
        await expect(setup.getByLabel("Foundation progress")).toHaveAttribute(
          "value",
          "8",
        );
        await expect(setup.getByLabel("Intake to check")).toHaveValue(
          ids.intake,
        );
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await page.screenshot({
          path: resolve("dist/ui-review/web-13-setup-desktop.png"),
          fullPage: true,
        });
        await setup
          .getByRole("button", { name: "Review document policy", exact: true })
          .click();
        await expect(
          page.getByRole("heading", {
            name: "Configure intake checklist",
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          page.getByRole("combobox", { name: "Intake", exact: true }),
        ).toHaveValue(ids.intake);
        await page
          .getByRole("button", { name: "Institution setup", exact: true })
          .click();
        await setup
          .getByRole("button", { name: "Review program", exact: true })
          .first()
          .click();
        await expect(
          page.getByRole("button", { name: "Add program", exact: true }),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Institution setup", exact: true })
          .click();
        await expect(setup.getByLabel("Foundation progress")).toBeVisible();
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(page.locator(".sidebar")).toHaveCSS(
          "transform",
          "matrix(1, 0, 0, 1, -240, 0)",
        );
        await page.screenshot({
          path: resolve("dist/ui-review/web-13-setup-mobile-top.png"),
        });
        await page.screenshot({
          path: resolve("dist/ui-review/web-13-setup-mobile.png"),
          fullPage: true,
        });
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        await page.context().setOffline(true);
        await expect(page.getByRole("alert")).toContainText("Connection lost");
        await expect(setup.getByLabel("Foundation progress")).toHaveCount(0);
        await page.context().setOffline(false);
        await page
          .getByRole("main")
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(setup.getByLabel("Foundation progress")).toBeVisible();
        await page.setViewportSize({ width: 1440, height: 1050 });
        await page
          .getByRole("button", { name: "Academic configuration", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Add campus", exact: true })
          .click();
        await page.getByLabel("Campus code", { exact: true }).fill("BRANCH");
        await page
          .getByLabel("Campus name", { exact: true })
          .fill("Browser campus");
        await page
          .getByRole("button", { name: "Save to server", exact: true })
          .click();
        await expect(
          page.getByRole("cell", {
            name: "BRANCH - Browser campus",
            exact: true,
          }),
        ).toBeVisible();
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await page.screenshot({
          path: resolve("dist/ui-review/web-03-academics.png"),
          fullPage: true,
        });
        const branch = (
          await ok(await api(ownerA, s, "/web/academics"))
        ).records.find((x) => x.payload.code === "BRANCH");
        await page
          .getByRole("row")
          .filter({ hasText: "BRANCH - Browser campus" })
          .getByRole("button", { name: "View / edit", exact: true })
          .click();
        await ok(
          await academic("update", branch.id, {
            kind: "campus",
            version: branch.version,
            payload: {
              ...branch.payload,
              name: "Updated by another administrator",
            },
          }),
        );
        await page
          .locator(".institution-feature")
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(
          page.getByLabel("Campus name", { exact: true }),
        ).toHaveValue("Browser campus");
        await page
          .getByRole("button", { name: "Save to server", exact: true })
          .click();
        await expect(page.getByRole("alert")).toContainText(
          "Someone changed this academic record",
        );
        assert.equal(
          (await ok(await api(ownerA, s, "/web/academics"))).records.find(
            (x) => x.id === branch.id,
          ).payload.name,
          "Updated by another administrator",
        );
        await page
          .getByRole("button", { name: "Admissions", exact: true })
          .click();
        await page
          .getByRole("button", { name: "New application", exact: true })
          .click();
        await page.getByLabel("First Name", { exact: true }).fill("Browser");
        await page.getByLabel("Last Name", { exact: true }).fill("Applicant");
        await page
          .getByLabel("Intake", { exact: true })
          .selectOption(ids.intake);
        await page
          .getByLabel("Cohort (optional)", { exact: true })
          .selectOption(ids.cohort);
        let dropped = false;
        await page.route("**/web/admissions/commands?*", async (route) => {
          if (!dropped) {
            dropped = true;
            await route.fetch();
            await route.abort("failed");
          } else await route.continue();
        });
        await page
          .getByRole("button", { name: "Save to server", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Retry last request" }),
        ).toBeVisible();
        await page.getByRole("button", { name: "Retry last request" }).click();
        await expect(
          page.getByRole("cell", { name: "Browser Applicant", exact: true }),
        ).toBeVisible();
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int FROM admission_applications WHERE school_id=$1 AND payload->>'firstName'='Browser'",
              [s],
            )
          ).rows[0].count,
          1,
        );
        await page.reload();
        await page
          .getByRole("button", { name: "Admissions", exact: true })
          .click();
        await expect(
          page.getByRole("cell", { name: "Browser Applicant", exact: true }),
        ).toBeVisible();
        await page
          .getByRole("row")
          .filter({ hasText: "Browser Applicant" })
          .getByRole("button", { name: "Review application" })
          .click();
        await expect(
          page.getByText("Identity document (required): Unverified", {
            exact: true,
          }),
        ).toBeVisible();
        for (const state of [
          "submitted",
          "under_review",
          "offered",
          "accepted",
        ]) {
          await page
            .getByRole("button", { name: "Change status", exact: true })
            .click();
          await page.locator('select[name="state"]').selectOption(state);
          await page
            .locator('textarea[name="reason"]')
            .fill("Application reviewed in browser");
          if (state === "offered")
            await page.locator('input[name="offerExpiresOn"]').fill(end);
          await page
            .getByRole("button", { name: "Save to server", exact: true })
            .click();
          await expect(
            page.getByRole("button", { name: "Change status", exact: true }),
          ).toBeVisible();
        }
        await page
          .getByRole("button", { name: "Review document", exact: true })
          .click();
        await page
          .locator('textarea[name="evidence"]')
          .fill("Original identity document inspected");
        await page
          .getByRole("button", { name: "Save to server", exact: true })
          .click();
        await expect(
          page.getByText(/Identity document \(required\): Verified/),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Confirm admission", exact: true })
          .click();
        await expect(
          page.getByText("No potential duplicates found.", { exact: true }),
        ).toBeVisible();
        await page.getByRole("checkbox").check();
        await page
          .locator('textarea[name="reason"]')
          .fill("All requirements and identity reviewed");
        await page
          .getByRole("button", { name: "Save to server", exact: true })
          .click();
        await expect(page.getByText(/Admitted as SCH-/)).toBeVisible();
        await page.setViewportSize({ width: 390, height: 844 });
        await page.screenshot({
          path: resolve("dist/ui-review/web-03-admission-mobile.png"),
          fullPage: true,
          animations: "disabled",
        });
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
          true,
        );
        assert.deepEqual(
          await page.evaluate(() => ({
            local: localStorage.length,
            session: sessionStorage.length,
          })),
          { local: 0, session: 0 },
        );
        assert.deepEqual(errors, []);
      },
    );
  },
);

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
  "online student profiles, registration and lifecycle are tenant scoped and transactional",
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
      year = new Date().getUTCFullYear(),
      start = `${year}-01-01`,
      end = `${year}-12-31`;
    const ids = Object.fromEntries(
      [
        "campus",
        "department",
        "program",
        "base",
        "advanced",
        "curriculum",
        "year",
        "period",
        "intake",
        "cohort",
        "offering",
        "advancedOffering",
        "nextIntake",
        "nextCohort",
      ].map((k) => [k, randomUUID()]),
    );
    const call = (
      module,
      action,
      id,
      input,
      auth = ownerA,
      school = s,
      extra = {},
    ) =>
      api(auth, school, "/web/" + module + "/commands", {
        body: { operationId: randomUUID(), action, subjectId: id, input },
        ...extra,
      });
    async function ok(res) {
      assert.equal(res.status, 200, await res.clone().text());
      return res.json();
    }
    const academic = async (kind, id, payload) =>
      ok(await call("academics", "create", id, { kind, payload }));
    const program = {
      code: "DICT",
      name: "Diploma in computing",
      departmentId: ids.department,
      awardType: "diploma",
      mode: "full_time",
      status: "draft",
    };
    const curriculum = {
      programId: ids.program,
      versionNumber: 1,
      name: "Computing curriculum",
      semesterCount: 2,
      status: "draft",
      units: [
        {
          unitId: ids.base,
          semester: 1,
          creditHundredths: null,
          requirement: "required",
          electiveGroup: null,
          prerequisiteIds: [],
        },
        {
          unitId: ids.advanced,
          semester: 2,
          creditHundredths: null,
          requirement: "required",
          electiveGroup: null,
          prerequisiteIds: [ids.base],
        },
      ],
    };
    const period = {
      yearId: ids.year,
      name: "Current semester",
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
    };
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
    await academic("campus", ids.campus, {
      code: "MAIN",
      name: "Main campus",
      status: "active",
    });
    await academic("department", ids.department, {
      code: "ICT",
      name: "Computing",
      employeeDepartmentId: null,
      status: "active",
    });
    await academic("program", ids.program, program);
    for (const [key, code] of [
      ["base", "ICT101"],
      ["advanced", "ICT201"],
    ])
      await academic("unit", ids[key], {
        code,
        name: key === "base" ? "Foundation unit" : "Advanced unit",
        departmentId: ids.department,
        contactHours: null,
        status: "active",
      });
    await academic("curriculum", ids.curriculum, curriculum);
    await ok(
      await call("academics", "update", ids.curriculum, {
        kind: "curriculum",
        version: 1,
        payload: { ...curriculum, status: "published" },
      }),
    );
    await ok(
      await call("academics", "update", ids.program, {
        kind: "program",
        version: 1,
        payload: { ...program, status: "active" },
      }),
    );
    await academic("year", ids.year, {
      name: String(year),
      startDate: start,
      endDate: end,
      status: "open",
    });
    await academic("period", ids.period, period);
    await academic("intake", ids.intake, intake);
    await academic("intake", ids.nextIntake, {
      ...intake,
      code: "NEXT",
      name: "Next intake",
    });
    await academic("cohort", ids.cohort, {
      code: "A",
      name: "Current cohort",
      intakeId: ids.intake,
      capacity: 20,
      status: "active",
    });
    await academic("cohort", ids.nextCohort, {
      code: "B",
      name: "Target cohort",
      intakeId: ids.nextIntake,
      capacity: 1,
      status: "active",
    });
    const offering = {
      unitId: ids.base,
      periodId: ids.period,
      campusId: ids.campus,
      section: "A",
      mode: "in_person",
      capacity: 1,
      curriculumIds: [ids.curriculum],
      status: "open",
    };
    await academic("offering", ids.offering, offering);
    await academic("offering", ids.advancedOffering, {
      ...offering,
      unitId: ids.advanced,
      section: "ADV",
    });
    await ok(
      await call("admissions", "policy", ids.intake, {
        version: 0,
        documents: [],
      }),
    );
    async function admit(firstName) {
      const id = randomUUID();
      await ok(
        await call("admissions", "create", id, {
          initialState: "draft",
          applicant: {
            firstName,
            lastName: "Student",
            birthDate: "2000-01-01",
            email: null,
            phone: null,
            intakeId: ids.intake,
            cohortId: ids.cohort,
          },
        }),
      );
      let version = 1;
      for (const state of [
        "submitted",
        "under_review",
        "offered",
        "accepted",
      ]) {
        await ok(
          await call("admissions", "transition", id, {
            version: version++,
            state,
            reason: "Verified applicant",
            offerExpiresOn: state === "offered" ? end : null,
          }),
        );
      }
      await ok(
        await call("admissions", "admit", id, {
          version,
          duplicateIds: [],
          existingStudentId: null,
          reason: "Identity reviewed",
        }),
      );
      const row = (
        await pool.query(
          "SELECT * FROM student_program_registrations WHERE school_id=$1 AND application_id=$2",
          [s, id],
        )
      ).rows[0];
      return { id: row.student_id, registrationId: row.id };
    }
    const first = await admit("Amina"),
      second = await admit("Baraka");
    const detail = async (person, auth = ownerA, school = s, extra = {}) =>
      ok(await api(auth, school, "/web/students/detail/" + person.id, extra));
    const reg = async (person) =>
      (await detail(person)).registrations.find(
        (x) => x.id === person.registrationId,
      );
    const command = (action, id, input) => call("students", action, id, input);
    let registrar;
    await t.test(
      "tenant and role checks protect directory, profiles and mutations without desktop credentials",
      async () => {
        assert.equal((await api(ownerB, s, "/web/students")).status, 403);
        assert.equal(
          (await api(ownerB, b.schoolId, "/web/students/detail/" + first.id))
            .status,
          404,
        );
        const token = (
          await service.login({ email: "owner-a@admin.test", password })
        ).accessToken;
        for (const role of [
          "registrar",
          "reception",
          "academic_admin",
          "tutor",
        ]) {
          const email = role + "@registration.test",
            invite = await service.inviteWorkspace(token, s, {
              email,
              assignment: {
                workspace: role === "tutor" ? "tutor" : "admin",
                role,
                scopeIds: [],
              },
            });
          await service.acceptInvitation({
            invitationToken: invite.invitationToken,
            name: role,
            password,
          });
          const auth = await login(email);
          assert.equal(
            (await api(auth, s, "/web/students", { legacy: false })).status,
            role === "registrar" ? 200 : 403,
          );
          assert.equal(
            (
              await api(auth, s, "/web/students/detail/" + first.id, {
                legacy: false,
              })
            ).status,
            role === "registrar" ? 200 : 403,
          );
          if (role === "registrar") registrar = auth;
          else
            assert.equal(
              (
                await call("students", "profile.save", first.id, {}, auth, s, {
                  legacy: false,
                })
              ).status,
              403,
            );
        }
        assert.equal(
          (await api(registrar, s, "/web/students", { legacy: true })).status,
          403,
        );
      },
    );
    const profile = {
      preferredName: "Amy",
      email: "AMY@student.test",
      phone: "+254700000000",
      address: "Nairobi",
      contacts: [
        {
          name: "Emergency Contact",
          phone: "+254711000000",
          email: null,
          relationship: "Parent",
          isEmergency: true,
        },
      ],
      sponsors: [
        {
          name: "Bursary Fund",
          phone: null,
          email: "bursary@student.test",
          reference: "Award A",
        },
      ],
    };
    await t.test(
      "contact profiles preserve admission identity, versions, receipts and audited rollback",
      async () => {
        const body = {
          operationId: randomUUID(),
          subjectId: first.id,
          action: "profile.save",
          input: {
            version: 0,
            profile,
            reason: "Verified contact information",
          },
        };
        const response = await api(registrar, s, "/web/students/commands", {
          body,
          legacy: false,
        });
        await ok(response);
        await ok(
          await api(registrar, s, "/web/students/commands", {
            body,
            legacy: false,
          }),
        );
        let d = await detail(first);
        assert.equal(d.profile.version, 1);
        assert.equal(d.profile.payload.email, "amy@student.test");
        assert.equal(d.student.payload.firstName, "Amina");
        assert.equal(
          (
            await command("profile.save", first.id, {
              version: 0,
              profile,
              reason: "Stale values",
            })
          ).status,
          409,
        );
        await pool.query(
          "CREATE FUNCTION reject_registration_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event LIKE 'registration.%' THEN RAISE EXCEPTION 'audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_registration_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_registration_audit()",
        );
        assert.equal(
          (
            await command("profile.save", first.id, {
              version: 1,
              profile: { ...profile, preferredName: "Should roll back" },
              reason: "Rollback test",
            })
          ).status,
          500,
        );
        await pool.query(
          "DROP TRIGGER reject_registration_audit ON audit_events; DROP FUNCTION reject_registration_audit()",
        );
        d = await detail(first);
        assert.equal(d.profile.version, 1);
        assert.equal(d.profile.payload.preferredName, "Amy");
      },
    );
    await t.test(
      "activation is explicit and concurrent course enrollment never oversells a seat",
      async () => {
        const pending = await ok(
          await api(ownerA, s, "/web/work-queues", {
            query: { queue: "registration" },
          }),
        );
        assert.equal(
          pending.records.some(
            (x) => x.registration_id === first.registrationId,
          ),
          true,
        );
        assert.equal(
          (
            await command("course.enroll", randomUUID(), {
              version: 0,
              registrationId: first.registrationId,
              offeringId: ids.offering,
              reason: "Before program activation",
            })
          ).status,
          409,
        );
        for (const person of [first, second])
          await ok(
            await command("program.activate", person.registrationId, {
              version: 1,
              reason: "Documents and program reviewed",
            }),
          );
        const activated = await ok(
          await api(ownerA, s, "/web/work-queues", {
            query: { queue: "registration" },
          }),
        );
        assert.equal(
          activated.records.some(
            (x) => x.registration_id === first.registrationId,
          ),
          false,
        );
        const today = new Intl.DateTimeFormat("en-CA", {
          timeZone: "Africa/Nairobi",
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
        }).format(new Date());
        const closedWindow =
          today === end
            ? { registrationStart: start, registrationEnd: start }
            : { registrationStart: end, registrationEnd: end };
        await ok(
          await call("academics", "update", ids.period, {
            kind: "period",
            version: 1,
            payload: { ...period, ...closedWindow },
          }),
        );
        const unavailable = await command("course.enroll", randomUUID(), {
          version: 0,
          registrationId: first.registrationId,
          offeringId: ids.offering,
          reason: "Outside registration dates",
        });
        assert.equal(unavailable.status, 409);
        assert.equal(
          (await unavailable.json()).error,
          "REGISTRATION_WINDOW_CLOSED",
        );
        await ok(
          await call("academics", "update", ids.period, {
            kind: "period",
            version: 2,
            payload: period,
          }),
        );
        await ok(
          await call("academics", "update", ids.intake, {
            kind: "intake",
            version: 1,
            payload: { ...intake, status: "closed" },
          }),
        );
        const results = await Promise.all(
          [first, second].map((person) =>
            command("course.enroll", randomUUID(), {
              version: 0,
              registrationId: person.registrationId,
              offeringId: ids.offering,
              reason: "Select foundation unit",
            }),
          ),
        );
        assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
        await ok(
          await call("academics", "update", ids.intake, {
            kind: "intake",
            version: 2,
            payload: intake,
          }),
        );
        const courses = (
          await pool.query(
            "SELECT * FROM course_registrations WHERE school_id=$1 AND status='registered'",
            [s],
          )
        ).rows;
        assert.equal(courses.length, 1);
        assert.equal(
          (
            await command("course.enroll", randomUUID(), {
              version: 0,
              registrationId: courses[0].registration_id,
              offeringId: ids.offering,
              reason: "Duplicate section",
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await call("academics", "update", ids.offering, {
              kind: "offering",
              version: 1,
              payload: { ...offering, unitId: ids.advanced },
            })
          ).status,
          409,
        );
        await ok(
          await command("course.withdraw", courses[0].id, {
            version: courses[0].version,
            reason: "Change selection",
          }),
        );
        await ok(
          await command("course.enroll", courses[0].id, {
            version: 2,
            registrationId: courses[0].registration_id,
            offeringId: ids.offering,
            reason: "Reselect offering",
          }),
        );
        await ok(
          await command("course.withdraw", courses[0].id, {
            version: 3,
            reason: "Release seat",
          }),
        );
      },
    );
    await t.test(
      "prerequisites require evidence and cannot be voided while dependent courses are registered",
      async () => {
        assert.equal(
          (
            await command("course.enroll", randomUUID(), {
              version: 0,
              registrationId: first.registrationId,
              offeringId: ids.advancedOffering,
              reason: "Missing prerequisite",
            })
          ).status,
          409,
        );
        const creditId = randomUUID();
        await ok(
          await command("credit.record", creditId, {
            registrationId: first.registrationId,
            unitId: ids.base,
            completedOn: start,
            evidence: "Verified previous institution transcript",
            reason: "Prior completion verified",
          }),
        );
        const courseId = randomUUID();
        assert.equal(
          (
            await command("course.enroll", randomUUID(), {
              version: 0,
              registrationId: first.registrationId,
              offeringId: ids.offering,
              reason: "Already verified completion",
            })
          ).status,
          409,
        );
        await ok(
          await command("course.enroll", courseId, {
            version: 0,
            registrationId: first.registrationId,
            offeringId: ids.advancedOffering,
            reason: "Prerequisite verified",
          }),
        );
        assert.equal(
          (
            await command("credit.record", randomUUID(), {
              registrationId: first.registrationId,
              unitId: ids.advanced,
              completedOn: start,
              evidence: "Cannot replace active course",
              reason: "Course is active",
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await command("credit.void", creditId, {
              version: 1,
              reason: "Dependent course still active",
            })
          ).status,
          409,
        );
        const p = await reg(first);
        await ok(
          await command("program.withdraw", first.registrationId, {
            version: p.version,
            reason: "Temporary withdrawal",
          }),
        );
        assert.equal(
          (await detail(first)).courses.find((x) => x.id === courseId).status,
          "withdrawn",
        );
        await ok(
          await command("credit.void", creditId, {
            version: 1,
            reason: "Evidence superseded",
          }),
        );
        let r = await reg(first);
        await ok(
          await command("program.readmit", r.id, {
            version: r.version,
            reason: "Readmission approved",
          }),
        );
        r = await reg(first);
        assert.equal(r.status, "pending_registration");
        await ok(
          await command("program.activate", r.id, {
            version: r.version,
            reason: "Reactivation reviewed",
          }),
        );
        assert.equal(
          (await detail(first)).courses.filter((x) => x.status === "registered")
            .length,
          0,
        );
      },
    );
    await t.test(
      "transfers serialize cohort capacity and preserve original program history",
      async () => {
        const before = await Promise.all([first, second].map(reg)),
          results = await Promise.all(
            [first, second].map((person, i) =>
              command("program.transfer", person.registrationId, {
                version: before[i].version,
                reason: "Transfer approved",
                intakeId: ids.nextIntake,
                cohortId: ids.nextCohort,
                newRegistrationId: randomUUID(),
              }),
            ),
          );
        assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
        for (let i = 0; i < 2; i++) {
          const d = await detail([first, second][i]);
          if (results[i].status === 200) {
            assert.equal(d.registrations.length, 2);
            assert.equal(
              d.registrations.find(
                (x) => x.id === [first, second][i].registrationId,
              ).status,
              "transferred",
            );
            assert.equal(
              d.registrations.find((x) => x.previous_registration_id).status,
              "pending_registration",
            );
          } else {
            assert.equal(d.registrations.length, 1);
            assert.equal(d.registrations[0].version, before[i].version);
          }
        }
      },
    );
    await t.test(
      "real browser edits contacts, activates a program and enrolls online on desktop and mobile",
      { skip: process.env.SCHOLAR_WEB_STUDENTS_E2E !== "1" },
      async () => {
        const person = await admit("Browser");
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
        await page
          .getByRole("button", { name: "Admitted students", exact: true })
          .click();
        await page
          .getByRole("row")
          .filter({ hasText: "Browser Student" })
          .getByRole("button", { name: "Follow journey" })
          .click();
        await page
          .getByRole("button", {
            name: "Review student registration",
            exact: true,
          })
          .click();
        await page
          .getByRole("button", { name: "Edit contact profile", exact: true })
          .click();
        await page
          .getByLabel("Preferred Name", { exact: true })
          .fill("Browser learner");
        await page.locator('textarea[name="reason"]').fill("Contacts verified");
        await page
          .getByRole("button", { name: "Confirm change", exact: true })
          .click();
        await expect(
          page.getByText(/Browser learner \/ No email/),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Activate program", exact: true })
          .click();
        await page
          .locator('textarea[name="reason"]')
          .fill("Academic registration approved");
        await page
          .getByRole("button", { name: "Confirm change", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Enroll in course", exact: true })
          .click();
        await page
          .getByLabel("Course offering", { exact: true })
          .selectOption(ids.offering);
        await page
          .locator('textarea[name="reason"]')
          .fill("Foundation unit selected");
        let dropped = false;
        await page.route("**/web/students/commands?*", async (route) => {
          if (!dropped) {
            dropped = true;
            await route.fetch();
            await route.abort("failed");
          } else await route.continue();
        });
        await page
          .getByRole("button", { name: "Confirm change", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Retry last request", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Withdraw course", exact: true }),
        ).toBeVisible();
        assert.equal((await detail(person)).courses.length, 1);
        await page.reload();
        await page
          .getByRole("button", { name: "Student registration", exact: true })
          .click();
        await page
          .getByRole("row")
          .filter({ hasText: "Browser Student" })
          .getByRole("button", { name: "Open student" })
          .click();
        await expect(
          page.getByRole("button", { name: "Withdraw course", exact: true }),
        ).toBeVisible();
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await page.screenshot({
          path: resolve("dist/ui-review/web-04-student.png"),
          fullPage: true,
          animations: "disabled",
        });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.screenshot({
          path: resolve("dist/ui-review/web-04-student-mobile.png"),
          fullPage: true,
          animations: "disabled",
        });
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        assert.deepEqual(
          await page.evaluate(() => [
            localStorage.length,
            sessionStorage.length,
          ]),
          [0, 0],
        );
        assert.deepEqual(errors, []);
      },
    );
  },
);

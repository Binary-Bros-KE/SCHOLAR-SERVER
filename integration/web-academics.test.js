import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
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
  },
);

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
    await t.test(
      "setup starts from saved tenant data and rejects cross-tenant access",
      async () => {
        const empty = await ok(await api(ownerA, s, "/web/setup/readiness"));
        assert.equal(empty.institution.name, "Institution A");
        assert.equal(empty.foundation.filter((x) => x.complete).length, 0);
        assert.equal(empty.intake, null);
        assert.equal(
          empty.staffSteps.every((x) => !x.complete),
          true,
        );
        assert.equal(
          (await api(ownerB, s, "/web/setup/readiness")).status,
          403,
        );
        assert.equal(
          (
            await api(ownerA, s, "/web/setup/readiness", {
              query: { intakeId: randomUUID() },
            })
          ).status,
          404,
        );
        assert.equal(
          (
            await api(ownerA, s, "/web/setup/readiness", {
              query: { after: "bad" },
            })
          ).status,
          400,
        );
      },
    );
    await t.test(
      "setup respects tenant suspension, subscription coverage and revoked membership",
      async () => {
        try {
          await pool.query(
            "UPDATE schools SET status='suspended' WHERE id=$1",
            [s],
          );
          assert.equal(
            (await api(ownerA, s, "/web/setup/readiness")).status,
            423,
          );
          await pool.query(
            "UPDATE schools SET status='active',subscription_required=true WHERE id=$1",
            [s],
          );
          const uncovered = await api(ownerA, s, "/web/setup/readiness");
          assert.equal(uncovered.status, 423);
          assert.equal((await uncovered.json()).error, "SUBSCRIPTION_REQUIRED");
          await pool.query(
            "UPDATE schools SET subscription_required=false WHERE id=$1",
            [s],
          );
          await pool.query(
            "UPDATE memberships SET active=false WHERE school_id=$1",
            [s],
          );
          assert.equal(
            (await api(ownerA, s, "/web/setup/readiness")).status,
            403,
          );
        } finally {
          await pool.query(
            "UPDATE schools SET status='active',subscription_required=false WHERE id=$1",
            [s],
          );
          await pool.query(
            "UPDATE memberships SET active=true WHERE school_id=$1",
            [s],
          );
        }
        assert.equal(
          (await api(ownerA, s, "/web/setup/readiness")).status,
          200,
        );
      },
    );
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
    await t.test(
      "setup checks the selected intake graph, explicit empty policy, date boundaries and bounded pagination",
      async () => {
        const get = async (query = {}) =>
          ok(
            await api(ownerA, s, "/web/setup/readiness", {
              query: { intakeId: ids.intake, ...query },
            }),
          );
        let readiness = await get();
        assert.equal(
          readiness.foundation.every((x) => x.complete),
          true,
        );
        assert.equal(readiness.intake.ready, false);
        assert.deepEqual(
          readiness.intake.checks.filter((x) => !x.complete).map((x) => x.id),
          ["policy"],
        );
        await pool.query(
          "INSERT INTO admission_policies(school_id,intake_id,version,payload) VALUES($1,$2,1,$3)",
          [s, ids.intake, { documents: [] }],
        );
        const originals = (
          await pool.query(
            "SELECT id,payload FROM academic_entities WHERE school_id=$1",
            [s],
          )
        ).rows;
        const extras = [];
        try {
          readiness = await get();
          assert.equal(readiness.intake.ready, true);
          assert.equal(readiness.intake.documentCount, 0);
          assert.equal(
            readiness.intake.followUp.find((x) => x.id === "fees").complete,
            false,
          );
          const change = async (id, patch) =>
            pool.query(
              "UPDATE academic_entities SET payload=payload || $3::jsonb WHERE school_id=$1 AND id=$2",
              [s, id, patch],
            );
          await change(ids.intake, {
            admissionsOpen: readiness.schoolDay,
            admissionsClose: readiness.schoolDay,
          });
          assert.equal((await get()).intake.ready, true);
          await change(ids.intake, {
            admissionsOpen: "2999-01-01",
            admissionsClose: null,
          });
          assert.equal(
            (await get()).intake.checks.find((x) => x.id === "window").complete,
            false,
          );
          await change(ids.intake, {
            admissionsOpen: null,
            admissionsClose: "2000-01-01",
          });
          assert.equal(
            (await get()).intake.checks.find((x) => x.id === "window").complete,
            false,
          );
          await change(ids.intake, {
            admissionsOpen: null,
            admissionsClose: null,
            campusId: randomUUID(),
          });
          assert.equal(
            (await get()).intake.checks.find((x) => x.id === "campus").complete,
            false,
          );
          // Another active campus must not make this intake ready.
          assert.equal(
            (await get()).foundation.find((x) => x.id === "campus").complete,
            true,
          );
          await change(ids.intake, { campusId: ids.campus });
          await change(ids.period, { status: "planned" });
          assert.equal((await get()).intake.ready, true);
          await change(ids.year, { status: "closed" });
          assert.equal(
            (await get()).intake.checks.find((x) => x.id === "calendar")
              .complete,
            false,
          );
          await change(ids.year, { status: "open" });
          await change(ids.unit, { status: "archived" });
          assert.equal(
            (await get()).intake.checks.find((x) => x.id === "curriculum")
              .complete,
            false,
          );
          await change(ids.unit, { status: "active" });
          await change(ids.curriculum, { programId: randomUUID() });
          assert.equal(
            (await get()).intake.checks.find((x) => x.id === "curriculum")
              .complete,
            false,
          );
          for (let n = 0; n < 101; n++) {
            const id = randomUUID();
            extras.push(id);
            await pool.query(
              "INSERT INTO academic_entities(school_id,id,kind,payload,version,business_key) VALUES($1,$2::uuid,'intake',$3,1,$2::uuid::text)",
              [
                s,
                id,
                {
                  ...originals.find((x) => x.id === ids.intake).payload,
                  code: "PAGE" + n,
                },
              ],
            );
          }
          const first = await ok(await api(ownerA, s, "/web/setup/readiness"));
          assert.equal(first.intakes.length, 100);
          assert.ok(first.next);
          const second = await ok(
            await api(ownerA, s, "/web/setup/readiness", {
              query: { after: first.next },
            }),
          );
          assert.equal(second.intakes.length, 2);
          assert.equal(second.next, null);
          assert.equal(
            second.intakes.some((x) =>
              first.intakes.some((y) => x.id === y.id),
            ),
            false,
          );
          const overflow = await pool.query(
            "INSERT INTO academic_entities(school_id,id,kind,payload,version,business_key) SELECT $1,gen_random_uuid(),'campus','{\"status\":\"active\"}'::jsonb,1,'setup-limit-'||n FROM generate_series(1,1900) n RETURNING id",
            [s],
          );
          extras.push(...overflow.rows.map((x) => x.id));
          const limited = await api(ownerA, s, "/web/setup/readiness");
          assert.equal(limited.status, 413);
          assert.equal((await limited.json()).error, "SETUP_CONTEXT_LIMIT");
        } finally {
          await pool.query(
            "DELETE FROM academic_entities WHERE school_id=$1 AND id=ANY($2::uuid[])",
            [s, extras],
          );
          for (const original of originals)
            await pool.query(
              "UPDATE academic_entities SET payload=$3 WHERE school_id=$1 AND id=$2",
              [s, original.id, original.payload],
            );
          await pool.query(
            "DELETE FROM admission_policies WHERE school_id=$1 AND intake_id=$2",
            [s, ids.intake],
          );
        }
      },
    );
    const ownerToken = (
      await service.login({ email: "owner-a@admin.test", password })
    ).accessToken;
    let registrar, scopedAdmin;
    await t.test(
      "Registrar can review admissions but cannot change academic configuration or checklists",
      async () => {
        for (const role of ["registrar", "super_admin", "reception"]) {
          const email = role + "@academic.test",
            invite = await service.inviteWorkspace(ownerToken, s, {
              email,
              assignment: { workspace: "admin", role, scopeIds: [] },
            });
          await service.acceptInvitation({
            invitationToken: invite.invitationToken,
            name: role,
            password,
          });
          const auth = await login(email);
          assert.equal(
            (await api(auth, s, "/web/setup/readiness", { legacy: false }))
              .status,
            role === "super_admin" ? 200 : 403,
          );
          const res = await api(auth, s, "/web/academics", { legacy: false });
          assert.equal(res.status, role === "super_admin" ? 200 : 403);
          assert.equal(
            (await api(auth, s, "/web/admissions", { legacy: false })).status,
            role === "reception" ? 403 : 200,
          );
          assert.equal(
            (await api(auth, s, "/web/admissions", { legacy: true })).status,
            403,
          );
          if (role === "registrar") registrar = auth;
          if (role === "super_admin") scopedAdmin = auth;
        }
        assert.equal(
          (
            await call(
              registrar,
              s,
              "admissions",
              "policy",
              ids.intake,
              { version: 0, documents: [] },
              { legacy: false },
            )
          ).status,
          403,
        );
        await ok(
          await call(
            scopedAdmin,
            s,
            "admissions",
            "policy",
            ids.intake,
            {
              version: 0,
              documents: [
                { code: "ID", name: "Identity document", required: true },
              ],
            },
            { legacy: false },
          ),
        );
        const noCsrf = await fetch(
          base +
            "/web/admissions/commands?" +
            new URLSearchParams({
              schoolId: s,
              workspace: "admin",
              legacy: "true",
            }),
          {
            method: "POST",
            headers: {
              Cookie: ownerA.cookie,
              Origin: origin,
              "Content-Type": "application/json",
            },
            body: "{}",
          },
        );
        assert.equal(noCsrf.status, 403);
      },
    );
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
      "online drafts, required-document review and simultaneous conversion are audited and duplicate safe",
      async () => {
        const id = randomUUID();
        let r = await ok(
          await call(
            registrar,
            s,
            "admissions",
            "create",
            id,
            { applicant, initialState: "draft" },
            { legacy: false },
          ),
        );
        const get = async () =>
          (await ok(await api(ownerA, s, "/web/admissions"))).records.find(
            (x) => x.id === id,
          );
        r = await get();
        assert.equal(r.payload.state, "draft");
        const draftJourney = await ok(
          await api(registrar, s, "/web/journey", {
            legacy: false,
            query: { kind: "application", id },
          }),
        );
        assert.equal(draftJourney.application.state, "draft");
        assert.equal(draftJourney.application.missingDocuments, 1);
        assert.equal(draftJourney.student, null);
        assert.equal(
          (
            await ok(
              await api(registrar, s, "/web/work-queues", {
                legacy: false,
                query: { queue: "admissions" },
              }),
            )
          ).records.some((x) => x.id === id),
          false,
        );
        for (const state of [
          "submitted",
          "under_review",
          "offered",
          "accepted",
        ]) {
          await ok(
            await call(
              registrar,
              s,
              "admissions",
              "transition",
              id,
              {
                version: r.version,
                state,
                reason: "Reviewed in browser",
                offerExpiresOn: state === "offered" ? end : null,
              },
              { legacy: false },
            ),
          );
          r = await get();
          const q = await ok(
            await api(registrar, s, "/web/work-queues", {
              legacy: false,
              query: { queue: "admissions", status: state },
            }),
          );
          assert.equal(
            q.records.some((x) => x.id === id),
            true,
          );
        }
        const admitInput = {
          version: r.version,
          duplicateIds: [],
          existingStudentId: null,
          reason: "Identity confirmed",
        };
        assert.equal(
          (
            await call(registrar, s, "admissions", "admit", id, admitInput, {
              legacy: false,
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int FROM student_program_registrations WHERE school_id=$1",
              [s],
            )
          ).rows[0].count,
          0,
        );
        await ok(
          await call(
            registrar,
            s,
            "admissions",
            "document",
            id,
            {
              version: r.version,
              code: "ID",
              verified: true,
              evidence: "Original inspected",
            },
            { legacy: false },
          ),
        );
        r = await get();
        const body = {
          operationId: randomUUID(),
          subjectId: id,
          action: "admit",
          input: { ...admitInput, version: r.version },
        };
        const responses = await Promise.all([
          api(registrar, s, "/web/admissions/commands", {
            body,
            legacy: false,
          }),
          call(registrar, s, "admissions", "admit", id, body.input, {
            legacy: false,
          }),
        ]);
        assert.deepEqual(responses.map((x) => x.status).sort(), [200, 409]);
        r = await get();
        assert.equal(r.payload.state, "admitted");
        assert.match(
          r.payload.conversion.admissionNumber,
          new RegExp("^SCH-" + year + "-000001$"),
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int FROM student_program_registrations WHERE school_id=$1",
              [s],
            )
          ).rows[0].count,
          1,
        );
        admitted = r;
        const convertedJourney = await ok(
          await api(registrar, s, "/web/journey", {
            legacy: false,
            query: { kind: "application", id },
          }),
        );
        assert.equal(convertedJourney.application.state, "admitted");
        assert.equal(
          convertedJourney.student.id,
          r.payload.conversion.studentId,
        );
        assert.equal(
          convertedJourney.selectedRegistration.id,
          r.payload.conversion.registrationId,
        );
        assert.equal(convertedJourney.billing, null);
        assert.equal(
          (
            await ok(
              await api(registrar, s, "/web/work-queues", {
                legacy: false,
                query: { queue: "admissions" },
              }),
            )
          ).records.some((x) => x.id === id),
          false,
        );
        try {
          await pool.query(
            'UPDATE admission_applications SET payload=payload||\'{"offerExpiresOn":"2000-01-01"}\'::jsonb WHERE school_id=$1 AND id=$2',
            [s, id],
          );
          const historical = await ok(
            await api(registrar, s, "/web/journey", {
              legacy: false,
              query: { kind: "application", id },
            }),
          );
          assert.equal(historical.application.offerExpired, false);
        } finally {
          await pool.query(
            "UPDATE admission_applications SET payload=$3 WHERE school_id=$1 AND id=$2",
            [s, id, r.payload],
          );
        }
        // Replay whichever operation succeeded: the response receipt must not allocate another number.
        if (responses[0].status === 200)
          await ok(
            await api(registrar, s, "/web/admissions/commands", {
              body,
              legacy: false,
            }),
          );
        assert.equal(
          (await api(ownerB, b.schoolId, "/web/admissions/duplicates/" + id))
            .status,
          404,
        );
        const second = randomUUID();
        await ok(
          await call(
            registrar,
            s,
            "admissions",
            "create",
            second,
            { applicant, initialState: "draft" },
            { legacy: false },
          ),
        );
        const matches = await ok(
          await api(registrar, s, "/web/admissions/duplicates/" + second, {
            legacy: false,
          }),
        );
        assert.ok(
          matches.candidates.some(
            (x) =>
              x.id === r.payload.conversion.studentId && x.type === "student",
          ),
        );
        let secondRecord = (
          await ok(await api(ownerA, s, "/web/admissions"))
        ).records.find((x) => x.id === second);
        for (const state of [
          "submitted",
          "under_review",
          "offered",
          "accepted",
        ]) {
          await ok(
            await call(
              registrar,
              s,
              "admissions",
              "transition",
              second,
              {
                version: secondRecord.version,
                state,
                reason: "Review second application",
                offerExpiresOn: state === "offered" ? end : null,
              },
              { legacy: false },
            ),
          );
          secondRecord = (
            await ok(await api(ownerA, s, "/web/admissions"))
          ).records.find((x) => x.id === second);
        }
        await ok(
          await call(
            registrar,
            s,
            "admissions",
            "document",
            second,
            {
              version: secondRecord.version,
              code: "ID",
              verified: true,
              evidence: "Original verified",
            },
            { legacy: false },
          ),
        );
        secondRecord = (
          await ok(await api(ownerA, s, "/web/admissions"))
        ).records.find((x) => x.id === second);
        const changed = await call(
          registrar,
          s,
          "admissions",
          "admit",
          second,
          {
            version: secondRecord.version,
            duplicateIds: [],
            existingStudentId: null,
            reason: "Unreviewed match",
          },
          { legacy: false },
        );
        assert.equal(changed.status, 409);
        assert.equal(
          (await changed.json()).error,
          "ADMISSION_DUPLICATE_REVIEW_CHANGED",
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int FROM student_program_registrations WHERE school_id=$1",
              [s],
            )
          ).rows[0].count,
          1,
        );
        assert.equal(
          (await ok(await api(ownerB, b.schoolId, "/web/admissions"))).records
            .length,
          0,
        );
      },
    );
    await t.test(
      "journey directory is bounded, searches literally and stays tenant scoped",
      async () => {
        const sample = (
          await pool.query(
            "SELECT payload FROM admission_applications WHERE school_id=$1 LIMIT 1",
            [s],
          )
        ).rows[0].payload;
        const extras = [];
        try {
          for (let n = 0; n < 51; n++) {
            const id = randomUUID();
            extras.push(id);
            await pool.query(
              "INSERT INTO admission_applications(school_id,id,payload) VALUES($1,$2,$3)",
              [
                s,
                id,
                {
                  ...sample,
                  firstName: "JourneyPage",
                  lastName: String(n),
                  state: "submitted",
                  conversion: null,
                },
              ],
            );
          }
          const first = await ok(
            await api(registrar, s, "/web/journey", {
              legacy: false,
              query: { kind: "application", search: "JourneyPage" },
            }),
          );
          assert.equal(first.records.length, 50);
          assert.ok(first.next);
          const q = await ok(
            await api(registrar, s, "/web/work-queues", {
              legacy: false,
              query: { queue: "admissions", search: "JourneyPage" },
            }),
          );
          assert.equal(q.records.length, 50);
          assert.equal(q.total, "51");
          assert.ok(q.next);
          assert.equal(JSON.stringify(q).includes("documents"), false);
          const last = await ok(
            await api(registrar, s, "/web/work-queues", {
              legacy: false,
              query: {
                queue: "admissions",
                search: "JourneyPage",
                after: q.next,
              },
            }),
          );
          assert.equal(last.records.length, 1);
          assert.equal(last.total, "51");
          assert.equal(last.next, null);
          assert.equal(
            q.records.some((x) => x.id === last.records[0].id),
            false,
          );
          const literalQueue = await ok(
            await api(registrar, s, "/web/work-queues", {
              legacy: false,
              query: { queue: "admissions", search: "%" },
            }),
          );
          assert.equal(literalQueue.total, "0");
          assert.equal(JSON.stringify(first).includes("documents"), false);
          const second = await ok(
            await api(registrar, s, "/web/journey", {
              legacy: false,
              query: {
                kind: "application",
                search: "JourneyPage",
                after: first.next,
              },
            }),
          );
          assert.equal(second.records.length, 1);
          assert.equal(second.next, null);
          assert.equal(
            first.records.some((x) => x.id === second.records[0].id),
            false,
          );
          const foreign = await ok(
            await api(ownerB, b.schoolId, "/web/journey", {
              query: { kind: "application", search: "JourneyPage" },
            }),
          );
          assert.equal(foreign.records.length, 0);
          assert.equal(
            (
              await api(ownerB, b.schoolId, "/web/journey", {
                query: { kind: "application", id: extras[0] },
              })
            ).status,
            404,
          );
          assert.equal(
            (
              await api(ownerA, s, "/web/journey", {
                query: { after: "invalid" },
              })
            ).status,
            400,
          );
          const literal = await ok(
            await api(ownerA, s, "/web/journey", {
              query: { kind: "application", search: "%" },
            }),
          );
          assert.equal(literal.records.length, 0);
        } finally {
          await pool.query(
            "DELETE FROM admission_applications WHERE school_id=$1 AND id=ANY($2::uuid[])",
            [s, extras],
          );
        }
      },
    );
    await t.test(
      "real responsive browser saves an academic record and application; uncertain responses replay once",
      { skip: process.env.SCHOLAR_WEB_ACADEMICS_E2E !== "1" },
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

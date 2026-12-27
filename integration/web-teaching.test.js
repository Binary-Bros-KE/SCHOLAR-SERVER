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
  "teaching scopes, attendance, timetable and moderated publication are authoritative",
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
          creditHundredths: 300,
          requirement: "required",
          electiveGroup: null,
          prerequisiteIds: [],
        },
        {
          unitId: ids.advanced,
          semester: 2,
          creditHundredths: 300,
          requirement: "required",
          electiveGroup: null,
          prerequisiteIds: [],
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
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Africa/Nairobi",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
    await ok(
      await call("academics", "update", ids.offering, {
        kind: "offering",
        version: 1,
        payload: { ...offering, capacity: 3 },
      }),
    );
    const courseIds = [randomUUID(), randomUUID()];
    for (const [i, person] of [first, second].entries()) {
      await ok(
        await call("students", "program.activate", person.registrationId, {
          version: 1,
          reason: "Verified registration",
        }),
      );
      await ok(
        await call("students", "course.enroll", courseIds[i], {
          registrationId: person.registrationId,
          offeringId: ids.offering,
          version: 0,
          reason: "Select unit",
        }),
      );
    }
    const ownerToken = (
      await service.login({ email: "owner-a@admin.test", password })
    ).accessToken;
    async function member(email, workspace, role) {
      const invite = await members(pool).inviteWorkspace(ownerToken, s, {
        email,
        assignment: { workspace, role, scopeIds: [] },
      });
      const result = await members(pool).acceptInvitation({
        invitationToken: invite.invitationToken,
        name: role + " " + email.split("@")[0],
        password,
      });
      return { auth: await login(email), id: result.userId };
    }
    const tutor = await member("tutor@teaching.test", "tutor", "tutor"),
      otherTutor = await member("other@teaching.test", "tutor", "tutor"),
      academicAdmin = await member(
        "academic@teaching.test",
        "admin",
        "academic_admin",
      ),
      registrar = await member("registrar@teaching.test", "admin", "registrar");
    const tc = (action, id, input, auth = ownerA, extra = {}) =>
      call("teaching", action, id, input, auth, s, extra);
    const catalog = async (auth = ownerA, extra = {}) =>
      ok(await api(auth, s, "/web/teaching", extra));
    const detail = async (auth = ownerA, extra = {}) =>
      ok(await api(auth, s, "/web/teaching/offering/" + ids.offering, extra));
    const access = (body, auth = ownerA, school = s, extra = {}) =>
      api(auth, school, "/web/students/access", { body, ...extra });
    let studentA, studentB;
    await t.test(
      "student portal access links an existing login once and is tenant scoped",
      async () => {
        const plain = async (email) => {
          const m = members(pool);
          await m.acceptInvitation({
            ...(await m.invite(null, s, { email, role: "staff" })),
            name: email.split("@")[0],
            password,
          });
        };
        for (const [i, person] of [first, second].entries()) {
          const email = i ? "beta@teaching.test" : "alpha@teaching.test";
          await plain(email);
          const body = {
            operationId: randomUUID(),
            studentId: person.id,
            action: "link",
            email,
            reason: "Identity verified",
          };
          assert.deepEqual(await ok(await access(body)), { linked: true });
          const replay = await ok(await access(body));
          assert.equal(replay.replayed, true);
          // The removed manual "create" action is refused, and a student is linked only once.
          assert.equal(
            (await access({ ...body, operationId: randomUUID(), action: "create" })).status,
            400,
          );
          await plain("again-" + email);
          assert.equal(
            (
              await access({
                ...body,
                operationId: randomUUID(),
                email: "again-" + email,
              })
            ).status,
            409,
          );
        }
        studentA = await login("alpha@teaching.test");
        studentB = await login("beta@teaching.test");
        assert.equal(
          (
            await access(
              {
                operationId: randomUUID(),
                studentId: first.id,
                action: "revoke",
                reason: "Registrar denied",
              },
              registrar.auth,
              s,
              { legacy: false },
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await access(
              {
                operationId: randomUUID(),
                studentId: first.id,
                action: "revoke",
                reason: "Foreign student",
              },
              ownerB,
              b.schoolId,
            )
          ).status,
          404,
        );
      },
    );
    await t.test(
      "student portal derives identity and rejects other workspaces, tenants and inactive identities",
      async () => {
        const opts = { workspace: "student", legacy: false };
        const portal = await ok(
          await api(studentA, s, "/web/student-portal", opts),
        );
        assert.equal(portal.student.id, first.id);
        assert.equal(portal.summary.balance, "0");
        assert.deepEqual(portal.receipts, []);
        await ok(
          await call("finance", "payment.record", randomUUID(), {
            studentId: first.id,
            amountMinor: 12345,
            method: "cash",
            reference: "PORTAL-A",
            paidOn: today,
            reason: "Private cashier note",
          }),
        );
        await ok(
          await call("finance", "payment.record", randomUUID(), {
            studentId: second.id,
            amountMinor: 999,
            method: "cash",
            reference: "PORTAL-B",
            paidOn: today,
            reason: "Other student private note",
          }),
        );
        const funded = await ok(
          await api(studentA, s, "/web/student-portal", opts),
        );
        assert.equal(funded.summary.balance, "-12345");
        assert.equal(funded.summary.unallocated, "12345");
        assert.equal(funded.receipts.length, 1);
        assert.equal(funded.receipts[0].amount_minor, "12345");
        assert.equal(funded.statement.at(-1).balance_minor, "-12345");
        assert.ok(!JSON.stringify(funded).includes("PORTAL-A"));
        assert.ok(!JSON.stringify(funded).includes("Private cashier note"));
        assert.ok(!JSON.stringify(funded).includes('"actor_id"'));

        const feeId = randomUUID();
        await ok(
          await call("finance", "fee.save", feeId, {
            version: 0,
            payload: {
              name: "Student semester fees",
              programId: ids.program,
              periodId: ids.period,
              status: "active",
              items: [
                { code: "TUITION", description: "Tuition", amountMinor: 20000 },
              ],
            },
            reason: "Approved fees",
          }),
        );
        await ok(
          await call("finance", "invoice.issue", randomUUID(), {
            registrationId: first.registrationId,
            feeId,
            feeVersion: 1,
            dueOn: end,
            reason: "Semester billing",
          }),
        );
        const billed = await ok(
          await api(studentA, s, "/web/student-portal", opts),
        );
        assert.equal(billed.invoices.length, 1);
        assert.equal(billed.invoices[0].outstanding_minor, "20000");
        assert.equal(billed.summary.balance, "7655");
        assert.equal(billed.summary.outstanding, "20000");
        const other = await ok(
          await api(studentB, s, "/web/student-portal", opts),
        );
        assert.equal(other.student.id, second.id);
        const injected = await ok(
          await api(studentA, s, "/web/student-portal", {
            ...opts,
            query: { studentId: second.id },
          }),
        );
        assert.equal(injected.student.id, first.id);
        assert.equal((await api(ownerA, s, "/web/student-portal")).status, 403);
        assert.equal(
          (
            await api(tutor.auth, s, "/web/student-portal", {
              workspace: "tutor",
              legacy: false,
            })
          ).status,
          403,
        );
        assert.ok(
          [403, 404].includes(
            (await api(studentA, b.schoolId, "/web/student-portal", opts))
              .status,
          ),
        );
        assert.equal(
          (await api(studentA, s, "/web/finance/student/" + first.id, opts))
            .status,
          403,
        );
        await pool.query(
          "UPDATE sync_records SET payload=jsonb_set(payload,'{active}','false') WHERE school_id=$1 AND entity_id=$2 AND entity_type='student'",
          [s, first.id],
        );
        try {
          assert.equal(
            (await api(studentA, s, "/web/student-portal", opts)).status,
            403,
          );
        } finally {
          await pool.query(
            "UPDATE sync_records SET payload=jsonb_set(payload,'{active}','true') WHERE school_id=$1 AND entity_id=$2 AND entity_type='student'",
            [s, first.id],
          );
        }
      },
    );
    const operations = async (auth = ownerA, extra = {}) =>
      ok(await api(auth, s, "/web/teaching/operations", extra));
    await t.test(
      "teaching day preserves scope, real unmarked counts and bounded literal filters",
      async () => {
        const d = await operations();
        const o = d.records.find((x) => x.id === ids.offering);
        assert.equal(d.day, today);
        assert.equal(o.attendance.eligible, 2);
        assert.equal(o.attendance.unmarked, 2);
        assert.equal(o.attendance.absent, 0);
        assert.equal(o.tutors, "0");
        assert.equal(
          (await operations(tutor.auth, { legacy: false, workspace: "tutor" }))
            .records.length,
          0,
        );
        assert.equal(
          (
            await api(registrar.auth, s, "/web/teaching/operations", {
              legacy: false,
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await api(studentA, s, "/web/teaching/operations", {
              legacy: false,
              workspace: "student",
            })
          ).status,
          403,
        );
        assert.equal(
          (await api(ownerB, s, "/web/teaching/operations")).status,
          403,
        );
        assert.equal(
          (await ok(await api(ownerB, b.schoolId, "/web/teaching/operations")))
            .records.length,
          0,
        );
        for (const query of [
          { day: "2026-02-30" },
          { day: "0000-01-01" },
          { after: "bad" },
          { search: "x".repeat(201) },
        ])
          assert.equal(
            (await api(ownerA, s, "/web/teaching/operations", { query }))
              .status,
            400,
          );
        assert.equal(
          (await operations(ownerA, { query: { search: "%" } })).records.length,
          0,
        );
        const extras = [];
        try {
          for (let n = 0; n < 26; n++) {
            const id = randomUUID();
            extras.push(id);
            await pool.query(
              "INSERT INTO academic_entities(school_id,id,kind,business_key,payload) VALUES($1,$2,'offering',$3,$4)",
              [s, id, "ops-" + n, { ...offering, section: "OPS-" + n }],
            );
          }
          const firstPage = await operations(ownerA, {
            query: { search: "OPS-" },
          });
          assert.equal(firstPage.records.length, 25);
          assert.ok(firstPage.next);
          const last = await operations(ownerA, {
            query: { search: "OPS-", after: firstPage.next },
          });
          assert.equal(last.records.length, 1);
          assert.equal(last.next, null);
          assert.equal(
            firstPage.records.some((x) => x.id === last.records[0].id),
            false,
          );
          assert.equal(
            (
              await operations(tutor.auth, {
                legacy: false,
                workspace: "tutor",
                query: { search: "OPS-" },
              })
            ).records.length,
            0,
          );
        } finally {
          await pool.query(
            "DELETE FROM academic_entities WHERE school_id=$1 AND id=ANY($2::uuid[])",
            [s, extras],
          );
        }
      },
    );
    await t.test(
      "only explicit current offering assignments expose tutor rosters; students never see other students or draft marks",
      async () => {
        assert.equal(
          (
            await api(tutor.auth, s, "/web/teaching/offering/" + ids.offering, {
              legacy: false,
              workspace: "tutor",
            })
          ).status,
          403,
        );
        await ok(
          await tc(
            "assignment.save",
            ids.offering,
            {
              offeringId: ids.offering,
              userId: tutor.id,
              active: true,
              version: 0,
              reason: "Teaching allocation",
            },
            academicAdmin.auth,
            { legacy: false },
          ),
        );
        await ok(
          await tc("assignment.save", ids.advancedOffering, {
            offeringId: ids.advancedOffering,
            userId: otherTutor.id,
            active: true,
            version: 0,
            reason: "Separate offering",
          }),
        );
        assert.equal(
          (await catalog(tutor.auth, { legacy: false, workspace: "tutor" }))
            .records.length,
          1,
        );
        const work = await operations(tutor.auth, {
          legacy: false,
          workspace: "tutor",
        });
        assert.deepEqual(
          work.records.map((x) => x.id),
          [ids.offering],
        );
        assert.equal(work.configure, false);
        assert.equal(work.records[0].tutors, "1");
        assert.equal(
          (
            await api(
              otherTutor.auth,
              s,
              "/web/teaching/offering/" + ids.offering,
              { legacy: false, workspace: "tutor" },
            )
          ).status,
          403,
        );
        assert.equal(
          (await api(registrar.auth, s, "/web/teaching", { legacy: false }))
            .status,
          403,
        );
        assert.equal((await api(ownerB, s, "/web/teaching")).status, 403);
        const own = await detail(studentA, {
          legacy: false,
          workspace: "student",
        });
        assert.equal(own.roster.length, 1);
        assert.equal(own.roster[0].name, "Amina Student");
        assert.doesNotMatch(
          JSON.stringify(own),
          /Baraka|PRIVATE|phone|sponsor/,
        );
        assert.equal(
          (
            await tc(
              "plan.save",
              ids.offering,
              { version: 0, assessments: [], reason: "Tutor denied" },
              tutor.auth,
              { legacy: false, workspace: "tutor" },
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await tc("attendance.save", randomUUID(), {}, studentA, {
              legacy: false,
              workspace: "student",
            })
          ).status,
          403,
        );
      },
    );
    let meetingA, meetingB;
    await t.test(
      "weekly meetings refuse room, tutor and student clashes including enrollments made later",
      async () => {
        meetingA = randomUUID();
        meetingB = randomUUID();
        const meeting = {
          weekday: 1,
          startMinute: 540,
          endMinute: 600,
          location: "Room A",
          active: true,
          version: 0,
          reason: "Weekly teaching",
        };
        await ok(
          await tc("meeting.save", meetingA, {
            ...meeting,
            offeringId: ids.offering,
          }),
        );
        const sessions = (
          await operations(tutor.auth, {
            legacy: false,
            workspace: "tutor",
            query: { day: start },
          })
        ).records[0].sessions;
        assert.equal(sessions.length, 1);
        assert.equal(sessions[0].location, "Room A");
        assert.equal(sessions[0].startMinute, 540);
        assert.equal(
          (
            await tc("meeting.save", meetingB, {
              ...meeting,
              offeringId: ids.advancedOffering,
              location: " room a ",
            })
          ).status,
          409,
        );
        await ok(
          await tc("meeting.save", meetingB, {
            ...meeting,
            offeringId: ids.advancedOffering,
            location: "Room B",
          }),
        );
        assert.equal(
          (
            await tc("assignment.save", ids.advancedOffering, {
              offeringId: ids.advancedOffering,
              userId: tutor.id,
              active: true,
              version: 0,
              reason: "Tutor timetable clash",
            })
          ).status,
          409,
        );
        const input = {
          registrationId: first.registrationId,
          offeringId: ids.advancedOffering,
          version: 0,
          reason: "Student timetable clash",
        };
        assert.equal(
          (await call("students", "course.enroll", randomUUID(), input)).status,
          409,
        );
        await ok(
          await tc("meeting.save", meetingB, {
            ...meeting,
            offeringId: ids.advancedOffering,
            weekday: 2,
            location: "Room B",
            version: 1,
          }),
        );
        await ok(await call("students", "course.enroll", randomUUID(), input));
        assert.equal(
          (await catalog(studentA, { legacy: false, workspace: "student" }))
            .timetable.length,
          2,
        );
      },
    );
    await t.test(
      "attendance is date-checked, versioned and idempotent without assuming unmarked students are present",
      async () => {
        const body = {
          operationId: randomUUID(),
          subjectId: randomUUID(),
          action: "attendance.save",
          input: {
            offeringId: ids.offering,
            courseId: courseIds[0],
            version: 0,
            day: today,
            status: "present",
            reason: "Class roll",
          },
        };
        const result = await ok(
          await api(tutor.auth, s, "/web/teaching/commands", {
            body,
            legacy: false,
            workspace: "tutor",
          }),
        );
        assert.equal(result.record.day, today);
        const roll = (
          await operations(tutor.auth, { legacy: false, workspace: "tutor" })
        ).records[0].attendance;
        assert.equal(roll.present, 1);
        assert.equal(roll.marked, 1);
        assert.equal(roll.unmarked, 1);
        await ok(
          await api(tutor.auth, s, "/web/teaching/commands", {
            body,
            legacy: false,
            workspace: "tutor",
          }),
        );
        const results = await Promise.all(
          ["late", "absent"].map((status) =>
            tc(
              "attendance.save",
              body.subjectId,
              { ...body.input, version: 1, status },
              tutor.auth,
              { legacy: false, workspace: "tutor" },
            ),
          ),
        );
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
        const future = new Date(today + "T00:00:00Z");
        future.setUTCDate(future.getUTCDate() + 1);
        assert.equal(
          (
            await tc(
              "attendance.save",
              randomUUID(),
              { ...body.input, day: future.toISOString().slice(0, 10) },
              tutor.auth,
              { legacy: false, workspace: "tutor" },
            )
          ).status,
          409,
        );
        assert.equal(
          (await detail(studentB, { legacy: false, workspace: "student" }))
            .attendance.length,
          0,
        );
      },
    );
    await t.test(
      "failed teaching audit writes roll back schedules, revisions and retry receipts",
      async () => {
        const before = (await catalog()).revision,
          operationId = randomUUID(),
          id = randomUUID();
        await pool.query(
          "CREATE FUNCTION reject_teaching_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event LIKE 'teaching.%' THEN RAISE EXCEPTION 'audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_teaching_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_teaching_audit()",
        );
        try {
          const body = {
            operationId,
            subjectId: id,
            action: "meeting.save",
            input: {
              offeringId: ids.offering,
              version: 0,
              weekday: 3,
              startMinute: 660,
              endMinute: 720,
              location: "Room rollback",
              active: true,
              reason: "Audit rollback test",
            },
          };
          assert.equal(
            (await api(ownerA, s, "/web/teaching/commands", { body })).status,
            500,
          );
        } finally {
          await pool.query(
            "DROP TRIGGER reject_teaching_audit ON audit_events; DROP FUNCTION reject_teaching_audit()",
          );
        }
        assert.equal((await catalog()).revision, before);
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int AS count FROM teaching_meetings WHERE school_id=$1 AND id=$2",
              [s, id],
            )
          ).rows[0].count,
          0,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int AS count FROM teaching_commands WHERE school_id=$1 AND operation_id=$2",
              [s, operationId],
            )
          ).rows[0].count,
          0,
        );
      },
    );
    await t.test(
      "dated attendance respects withdrawal gaps, future dates and closed periods",
      async () => {
        const original = (
          await pool.query(
            "SELECT history FROM course_registrations WHERE school_id=$1 AND id=$2",
            [s, courseIds[0]],
          )
        ).rows[0].history;
        const offset = (n) => {
          const d = new Date(today + "T12:00:00Z");
          d.setUTCDate(d.getUTCDate() + n);
          return d.toISOString();
        };
        try {
          await pool.query(
            "UPDATE course_registrations SET history=$3 WHERE school_id=$1 AND id=$2",
            [
              s,
              courseIds[0],
              JSON.stringify([
                { action: "course.enroll", at: offset(-3) },
                { action: "course.withdraw", at: offset(-2) },
                { action: "course.enroll", at: offset(0) },
              ]),
            ],
          );
          const gap = offset(-1).slice(0, 10),
            before = offset(-3).slice(0, 10);
          const dated = await operations(ownerA, { query: { day: gap } });
          assert.equal(
            dated.records.find((x) => x.id === ids.offering).attendance
              .eligible,
            0,
          );
          assert.equal(
            (await operations(ownerA, { query: { day: before } })).records.find(
              (x) => x.id === ids.offering,
            ).attendance.eligible,
            1,
          );
          const detailGap = await ok(
            await api(ownerA, s, "/web/teaching/offering/" + ids.offering, {
              query: { day: gap },
            }),
          );
          assert.equal(
            detailGap.roster.find((x) => x.id === courseIds[0])
              .attendanceEligible,
            false,
          );
          const future = offset(1).slice(0, 10);
          assert.equal(
            (await operations(ownerA, { query: { day: future } })).records.find(
              (x) => x.id === ids.offering,
            ).canMark,
            false,
          );
          assert.equal(
            (
              await ok(
                await api(ownerA, s, "/web/teaching/offering/" + ids.offering, {
                  query: { day: future },
                }),
              )
            ).attendanceOpen,
            false,
          );
        } finally {
          await pool.query(
            "UPDATE course_registrations SET history=$3 WHERE school_id=$1 AND id=$2",
            [s, courseIds[0], JSON.stringify(original)],
          );
        }
        const period = (
          await pool.query(
            "SELECT payload FROM academic_entities WHERE school_id=$1 AND id=$2",
            [s, ids.period],
          )
        ).rows[0].payload;
        try {
          await pool.query(
            'UPDATE academic_entities SET payload=payload||\'{"status":"closed"}\'::jsonb WHERE school_id=$1 AND id=$2',
            [s, ids.period],
          );
          assert.equal(
            (await operations()).records.find((x) => x.id === ids.offering)
              .canMark,
            false,
          );
        } finally {
          await pool.query(
            "UPDATE academic_entities SET payload=$3 WHERE school_id=$1 AND id=$2",
            [s, ids.period, period],
          );
        }
      },
    );
    const assessments = [
      {
        id: randomUUID(),
        name: "Coursework",
        date: today,
        maxScoreMinor: 300,
        weightBasisPoints: 4000,
      },
      {
        id: randomUUID(),
        name: "Exam",
        date: today,
        maxScoreMinor: 700,
        weightBasisPoints: 6000,
      },
    ];
    const progression = async (auth = ownerA, extra = {}) =>
      ok(
        await api(auth, s, "/web/progression", {
          ...extra,
          query: { periodId: ids.period, ...extra.query },
        }),
      );
    const progressionSave = (body, auth = ownerA, extra = {}) =>
      api(auth, s, "/web/progression/commands", { ...extra, body });
    const decisionInput = (r, decision = "hold") => ({
      operationId: randomUUID(),
      registrationId: r.id,
      periodId: ids.period,
      version: r.decision?.version ?? 0,
      fingerprint: r.fingerprint,
      decision,
      reason: "Registrar reviewed semester evidence",
    });
    let heldReview;
    const academicRecord = async (id, auth = ownerA, extra = {}) =>
      ok(
        await api(auth, s, "/web/academic-records", {
          ...extra,
          query: id ? { studentId: id } : undefined,
        }),
      );
    const transcriptCommand = (body, auth = ownerA, extra = {}) =>
      api(auth, s, "/web/academic-records/commands", { ...extra, body });
    const transcriptRead = (id, auth = ownerA, extra = {}) =>
      api(auth, s, "/web/academic-records/transcript/" + id, extra);
    let issuedTranscript, transcriptRequest, initialRecord;

    let markA, publication;
    await t.test(
      "draft marks stay private; publication needs a complete plan and reviewed current roster",
      async () => {
        await ok(
          await tc("plan.save", ids.offering, {
            version: 0,
            assessments,
            reason: "Assessment design",
          }),
        );
        assert.equal(
          (await operations()).records.find((x) => x.id === ids.offering)
            .assessment.missingMarks,
          4,
        );
        assert.equal(
          (
            await tc("results.publish", randomUUID(), {
              offeringId: ids.offering,
              revision: (await detail()).revision,
              reason: "Missing marks",
            })
          ).status,
          400,
        );
        for (const [i, courseId] of courseIds.entries())
          for (const [j, a] of assessments.entries()) {
            const id = randomUUID();
            if (i === 0 && j === 0) markA = id;
            await ok(
              await tc(
                "mark.save",
                id,
                {
                  offeringId: ids.offering,
                  courseId,
                  assessmentId: a.id,
                  version: 0,
                  state: i === 1 && j === 0 ? "absent" : "scored",
                  scoreMinor:
                    i === 1 && j === 0
                      ? null
                      : i === 0
                        ? j === 0
                          ? 100
                          : 300
                        : 700,
                  reason: "Draft score entered",
                },
                tutor.auth,
                { legacy: false, workspace: "tutor" },
              ),
            );
          }
        assert.equal(
          (
            await tc("plan.save", ids.offering, {
              version: 1,
              assessments,
              reason: "Cannot rewrite marked plan",
            })
          ).status,
          409,
        );
        let own = await detail(studentA, {
          legacy: false,
          workspace: "student",
        });
        assert.deepEqual(own.marks, []);
        assert.deepEqual(own.plan.payload, []);
        assert.equal(own.publications.length, 0);
        const revision = (await detail()).revision,
          bodies = [0, 1].map(() => ({
            operationId: randomUUID(),
            subjectId: randomUUID(),
            action: "results.publish",
            input: {
              offeringId: ids.offering,
              revision,
              reason: "Reviewed scores and roster",
            },
          }));
        const results = await Promise.all(
          bodies.map((body) =>
            api(academicAdmin.auth, s, "/web/teaching/commands", {
              body,
              legacy: false,
            }),
          ),
        );
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
        const winner = results[0].status === 200 ? 0 : 1;
        await ok(
          await api(academicAdmin.auth, s, "/web/teaching/commands", {
            body: bodies[winner],
            legacy: false,
          }),
        );
        publication = bodies[winner].subjectId;
        own = await detail(studentA, { legacy: false, workspace: "student" });
        assert.equal(own.publications[0].payload.results.length, 1);
        assert.equal(
          own.publications[0].payload.results[0].totalHundredths,
          3905,
        );
        assert.doesNotMatch(JSON.stringify(own), /Baraka/);
        assert.equal(
          (await detail(studentB, { legacy: false, workspace: "student" }))
            .publications[0].payload.results[0].totalHundredths,
          6000,
        );
        assert.equal(
          (
            await tc(
              "mark.save",
              markA,
              {
                offeringId: ids.offering,
                courseId: courseIds[0],
                assessmentId: assessments[0].id,
                version: 1,
                state: "scored",
                scoreMinor: 200,
                reason: "Locked while published",
              },
              tutor.auth,
              { legacy: false, workspace: "tutor" },
            )
          ).status,
          409,
        );
        await assert.rejects(
          pool.query(
            "UPDATE teaching_publications SET payload='{}'::jsonb WHERE school_id=$1 AND id=$2",
            [s, publication],
          ),
          /immutable/,
        );
      },
    );
    const completion = async (registrationId, auth = ownerA, extra = {}) =>
      ok(
        await api(auth, s, "/web/completion", {
          query: { registrationId },
          ...extra,
        }),
      );
    const completionCommand = (body, auth = ownerA, extra = {}) =>
      api(auth, s, "/web/completion/commands", { body, ...extra });
    let completionPolicy;
    await t.test(
      "publication withdrawal hides results before corrections; removed tutors and revoked student links cannot continue",
      async () => {
        await ok(
          await tc("results.withdraw", publication, {
            offeringId: ids.offering,
            version: 1,
            reason: "Moderation correction",
          }),
        );
        assert.equal(
          (await detail(studentA, { legacy: false, workspace: "student" }))
            .publications.length,
          0,
        );
        await ok(
          await tc(
            "mark.save",
            markA,
            {
              offeringId: ids.offering,
              courseId: courseIds[0],
              assessmentId: assessments[0].id,
              version: 1,
              state: "scored",
              scoreMinor: 200,
              reason: "Corrected score",
            },
            tutor.auth,
            { legacy: false, workspace: "tutor" },
          ),
        );
        await ok(
          await tc("results.publish", randomUUID(), {
            offeringId: ids.offering,
            revision: (await detail()).revision,
            reason: "Republished after review",
          }),
        );
        assert.equal(
          (await detail(studentA, { legacy: false, workspace: "student" }))
            .publications[0].payload.results[0].totalHundredths,
          5238,
        );
        assert.equal((await detail()).publications.length, 2);
        const completed = (await operations()).records.find(
          (x) => x.id === ids.offering,
        ).assessment;
        assert.equal(completed.missingMarks, 0);
        assert.equal(completed.published, true);
        await ok(
          await tc("assignment.save", ids.offering, {
            offeringId: ids.offering,
            userId: tutor.id,
            version: 1,
            active: false,
            reason: "Teaching reassigned",
          }),
        );
        assert.equal(
          (
            await api(tutor.auth, s, "/web/teaching/offering/" + ids.offering, {
              legacy: false,
              workspace: "tutor",
            })
          ).status,
          403,
        );
        assert.equal(
          (await operations(tutor.auth, { legacy: false, workspace: "tutor" }))
            .records.length,
          0,
        );
        await ok(
          await tc("assignment.save", ids.offering, {
            offeringId: ids.offering,
            userId: tutor.id,
            version: 2,
            active: true,
            reason: "Restore assignment",
          }),
        );
        await ok(
          await access({
            operationId: randomUUID(),
            studentId: first.id,
            action: "revoke",
            reason: "Account access review",
          }),
        );
        assert.equal(
          (
            await api(studentA, s, "/web/teaching", {
              legacy: false,
              workspace: "student",
            })
          ).status,
          401,
        );
        await ok(
          await access({
            operationId: randomUUID(),
            studentId: first.id,
            action: "link",
            email: "alpha@teaching.test",
            reason: "Identity reverified",
          }),
        );
        assert.equal(
          (
            await api(studentA, s, "/web/student-portal", {
              workspace: "student",
              legacy: false,
            })
          ).status,
          401,
        );
        studentA = await login("alpha@teaching.test");
        assert.equal(
          (await detail(studentA, { legacy: false, workspace: "student" }))
            .publications[0].payload.results[0].totalHundredths,
          5238,
        );
      },
    );
  },
);

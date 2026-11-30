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
      const invite = await service.inviteWorkspace(ownerToken, s, {
        email,
        assignment: { workspace, role, scopeIds: [] },
      });
      const result = await service.acceptInvitation({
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
      "browser student invitations are single-use, tenant scoped and keep secrets out of receipts",
      async () => {
        for (const [i, person] of [first, second].entries()) {
          const body = {
            operationId: randomUUID(),
            studentId: person.id,
            action: "invite",
            email: i ? "beta@teaching.test" : "alpha@teaching.test",
            reason: "Identity verified",
          };
          const invite = await ok(await access(body));
          assert.ok(invite.invitationToken);
          const replay = await ok(await access(body));
          assert.equal(replay.invitationToken, undefined);
          assert.equal(replay.replayed, true);
          assert.doesNotMatch(
            JSON.stringify(
              (
                await pool.query(
                  "SELECT response FROM registration_commands WHERE school_id=$1 AND operation_id=$2",
                  [s, body.operationId],
                )
              ).rows,
            ),
            new RegExp(invite.invitationToken),
          );
          await ok(
            await publicPost("/web/auth/activate", {
              invitationToken: invite.invitationToken,
              name: i ? "Baraka Student" : "Amina Student",
              password,
            }),
          );
          assert.equal(
            (
              await publicPost("/web/auth/activate", {
                invitationToken: invite.invitationToken,
                name: "Again",
                password,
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
    await t.test(
      "academic records are published-only, identity-scoped and read-only for students",
      async () => {
        initialRecord = await academicRecord(first.id);
        assert.equal(initialRecord.canIssue, false);
        assert.ok(
          initialRecord.record.snapshot.courses.every((c) => c.score === null),
        );
        const own = await academicRecord(null, studentA, {
          workspace: "student",
          legacy: false,
        });
        assert.equal(own.record.snapshot.student.id, first.id);
        assert.equal(own.students.length, 0);
        assert.equal(own.canIssue, false);
        assert.doesNotMatch(JSON.stringify(own), /Baraka|score_minor|marks/);
        assert.equal(
          (
            await api(studentA, s, "/web/academic-records", {
              workspace: "student",
              legacy: false,
              query: { studentId: second.id },
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await api(tutor.auth, s, "/web/academic-records", {
              workspace: "tutor",
              legacy: false,
            })
          ).status,
          403,
        );
        assert.equal(
          (await api(ownerB, s, "/web/academic-records")).status,
          403,
        );
        assert.equal(
          (
            await api(ownerA, s, "/web/academic-records", {
              query: { studentId: randomUUID() },
            })
          ).status,
          404,
        );
        assert.equal(
          (
            await academicRecord(first.id, academicAdmin.auth, {
              legacy: false,
            })
          ).canIssue,
          false,
        );
        const request = {
          operationId: randomUUID(),
          action: "issue",
          studentId: first.id,
          fingerprint: initialRecord.record.fingerprint,
          reason: "Registrar approved transcript",
        };
        assert.equal((await transcriptCommand(request)).status, 409);
        assert.equal(
          (
            await transcriptCommand(request, studentA, {
              workspace: "student",
              legacy: false,
            })
          ).status,
          403,
        );
      },
    );

    await t.test(
      "semester review scopes published evidence and refuses progression without complete results",
      async () => {
        const d = await progression();
        assert.equal(d.canDecide, true);
        assert.equal(d.records.length, 2);
        assert.ok(
          d.records.every(
            (r) => !r.ready && r.courses.every((c) => c.score === null),
          ),
        );
        heldReview = d.records.find((r) => r.id === first.registrationId);
        assert.equal(
          (await progressionSave(decisionInput(heldReview, "progress"))).status,
          409,
        );
        await ok(await progressionSave(decisionInput(heldReview)));
        assert.equal(
          (await progression(registrar.auth, { legacy: false })).canDecide,
          true,
        );
        const readOnly = await progression(academicAdmin.auth, {
          legacy: false,
        });
        assert.equal(readOnly.canDecide, false);
        assert.equal(
          (
            await progressionSave(
              decisionInput(heldReview),
              academicAdmin.auth,
              { legacy: false },
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await api(studentA, s, "/web/progression", {
              workspace: "student",
              legacy: false,
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await api(tutor.auth, s, "/web/progression", {
              workspace: "tutor",
              legacy: false,
            })
          ).status,
          403,
        );
        assert.equal((await api(ownerB, s, "/web/progression")).status, 403);
        assert.equal(
          (
            await api(ownerA, s, "/web/progression", {
              query: { periodId: randomUUID() },
            })
          ).status,
          404,
        );
        assert.equal(
          (await progression(ownerA, { query: { search: "%" } })).records
            .length,
          0,
        );
        assert.equal(
          (
            await api(ownerA, s, "/web/progression", {
              query: { after: "bad" },
            })
          ).status,
          400,
        );
      },
    );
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
    await t.test(
      "Registrar decisions are versioned, duplicate-safe, evidence-bound and audit-atomic",
      async () => {
        const d = await progression();
        const firstReview = d.records.find(
            (r) => r.id === first.registrationId,
          ),
          secondReview = d.records.find((r) => r.id === second.registrationId);
        assert.equal(firstReview.decision.current, false);
        assert.equal(secondReview.ready, true);
        const body = decisionInput(secondReview, "progress");
        const saved = await ok(
          await progressionSave(body, registrar.auth, { legacy: false }),
        );
        assert.equal(saved.version, 1);
        assert.equal(
          (
            await ok(
              await progressionSave(body, registrar.auth, { legacy: false }),
            )
          ).replayed,
          true,
        );
        assert.equal(
          (
            await progressionSave(
              { ...body, reason: "Changed request" },
              registrar.auth,
              { legacy: false },
            )
          ).status,
          409,
        );
        assert.equal(
          (
            await progressionSave(decisionInput(secondReview), registrar.auth, {
              legacy: false,
            })
          ).status,
          409,
        );
        const latest = (await progression()).records.find(
          (r) => r.id === second.registrationId,
        );
        const responses = await Promise.all([
          progressionSave(decisionInput(latest)),
          progressionSave(decisionInput(latest)),
        ]);
        assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
        await pool.query(
          "CREATE FUNCTION reject_progression_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event='progression.decided' THEN RAISE EXCEPTION 'fixture audit rejection'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_progression_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_progression_audit()",
        );
        const failed = decisionInput(firstReview);
        try {
          assert.equal((await progressionSave(failed)).status, 500);
        } finally {
          await pool.query(
            "DROP TRIGGER reject_progression_audit ON audit_events; DROP FUNCTION reject_progression_audit()",
          );
        }
        assert.equal(
          (
            await pool.query(
              "SELECT 1 FROM progression_commands WHERE school_id=$1 AND operation_id=$2",
              [s, failed.operationId],
            )
          ).rowCount,
          0,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT version FROM progression_decisions WHERE school_id=$1 AND registration_id=$2 AND period_id=$3",
              [s, first.registrationId, ids.period],
            )
          ).rows[0].version,
          1,
        );
        for (const sql of [
          "UPDATE progression_history SET reason='modified' WHERE school_id=$1",
          "DELETE FROM progression_history WHERE school_id=$1",
        ]) {
          await assert.rejects(pool.query(sql, [s]), (e) => e.code === "23514");
        }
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
      "curriculum policy assignment and Registrar completion evidence are scoped, versioned and audited",
      async () => {
        await ok(await api(ownerA, s, "/web/completion/catalog"));
        const unassigned = await completion(second.registrationId);
        assert.equal(unassigned.ready, false);
        assert.equal((await api(ownerB, s, "/web/completion")).status, 403);
        assert.equal(
          (
            await api(tutor.auth, s, "/web/completion", {
              workspace: "tutor",
              legacy: false,
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await api(studentA, s, "/web/completion", {
              workspace: "student",
              legacy: false,
            })
          ).status,
          403,
        );
        const policy = {
          name: "Completion fixture policy",
          gpa: true,
          bands: [
            {
              label: "Fail",
              minimumHundredths: 0,
              pass: false,
              pointsHundredths: 0,
            },
            {
              label: "Pass",
              minimumHundredths: 5000,
              pass: true,
              pointsHundredths: 200,
            },
          ],
          completion: {
            minimumCreditsHundredths: 600,
            recognizedLearning: "count_credits",
            requireAllRequiredUnits: true,
            approval: "registrar",
          },
        };
        const draft = await ok(
          await api(ownerA, s, "/web/grading-policies/commands", {
            body: {
              operationId: randomUUID(),
              action: "save",
              policyId: null,
              version: 0,
              policy,
              reason: "Define completion policy",
            },
          }),
        );
        const assignment = {
          operationId: randomUUID(),
          action: "assign",
          curriculumId: ids.curriculum,
          policyId: draft.id,
          version: 0,
          reason: "Use this scale for the curriculum",
        };
        assert.equal((await completionCommand(assignment)).status, 404);
        await ok(
          await api(ownerA, s, "/web/grading-policies/commands", {
            body: {
              operationId: randomUUID(),
              action: "publish",
              policyId: draft.id,
              version: 1,
              policy: null,
              reason: "Publish completion scale",
            },
          }),
        );
        completionPolicy = draft.id;
        assert.equal(
          (
            await completionCommand(assignment, registrar.auth, {
              legacy: false,
            })
          ).status,
          403,
        );
        await ok(
          await completionCommand(assignment, academicAdmin.auth, {
            legacy: false,
          }),
        );
        assert.equal(
          (
            await ok(
              await completionCommand(assignment, academicAdmin.auth, {
                legacy: false,
              }),
            )
          ).replayed,
          true,
        );
        assert.equal(
          (
            await completionCommand(
              { ...assignment, reason: "Altered operation" },
              academicAdmin.auth,
              { legacy: false },
            )
          ).status,
          409,
        );
        let r = await completion(second.registrationId);
        assert.equal(r.ready, false);
        assert.equal(r.earnedCreditsHundredths, "300");
        assert.ok(r.blockers.some((x) => x.includes("Advanced unit")));
        const body = (r, decision = "approve") => ({
          operationId: randomUUID(),
          action: "decide",
          registrationId: r.id,
          version: r.decision?.version ?? 0,
          fingerprint: r.fingerprint,
          decision,
          reason: "Registrar reviewed the current academic evidence",
        });
        assert.equal((await completionCommand(body(r))).status, 409);
        const priorId = randomUUID();
        await ok(
          await call("students", "credit.record", priorId, {
            registrationId: second.registrationId,
            unitId: ids.advanced,
            completedOn: today,
            evidence: "Verified external qualification",
            reason: "Recognize prior learning",
          }),
        );
        assert.equal((await completionCommand(body(r, "hold"))).status, 409);
        r = await completion(second.registrationId);
        assert.equal(r.ready, true);
        assert.equal(r.earnedCreditsHundredths, "600");
        assert.equal(r.gpaHundredths, 200);
        assert.equal(
          (
            await completionCommand(body(r), academicAdmin.auth, {
              legacy: false,
            })
          ).status,
          403,
        );
        await pool.query(
          "CREATE FUNCTION reject_completion_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event='completion.decide' THEN RAISE EXCEPTION 'fixture audit rejection'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_completion_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_completion_audit()",
        );
        const approved = body(r);
        try {
          assert.equal(
            (
              await completionCommand(approved, registrar.auth, {
                legacy: false,
              })
            ).status,
            500,
          );
        } finally {
          await pool.query(
            "DROP TRIGGER reject_completion_audit ON audit_events; DROP FUNCTION reject_completion_audit()",
          );
        }
        assert.equal(
          (
            await pool.query(
              "SELECT 1 FROM completion_commands WHERE school_id=$1 AND operation_id=$2",
              [s, approved.operationId],
            )
          ).rowCount,
          0,
        );
        assert.equal((await completion(second.registrationId)).decision, null);
        await ok(
          await completionCommand(approved, registrar.auth, { legacy: false }),
        );
        assert.equal(
          (
            await ok(
              await completionCommand(approved, registrar.auth, {
                legacy: false,
              }),
            )
          ).replayed,
          true,
        );
        assert.equal(
          (await completion(second.registrationId)).decision.sourceCurrent,
          true,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT status FROM student_program_registrations WHERE school_id=$1 AND id=$2",
              [s, second.registrationId],
            )
          ).rows[0].status,
          "active",
        );
        const concurrent = await completion(second.registrationId);
        const responses = await Promise.all([
          completionCommand(body(concurrent, "hold")),
          completionCommand(body(concurrent, "hold")),
        ]);
        assert.deepEqual(responses.map((x) => x.status).sort(), [200, 409]);
        const next = await completion(second.registrationId);
        await ok(await completionCommand(body(next)));
        for (const table of [
          "completion_history",
          "curriculum_grading_history",
        ])
          await assert.rejects(
            pool.query(
              `UPDATE ${table} SET reason='changed' WHERE school_id=$1`,
              [s],
            ),
            (e) => e.code === "23514",
          );
        await ok(
          await call("students", "credit.void", priorId, {
            version: 1,
            reason: "Evidence temporarily withdrawn for verification",
          }),
        );
        assert.equal(
          (await completion(second.registrationId)).decision.sourceCurrent,
          false,
        );
        await ok(
          await call("students", "credit.record", randomUUID(), {
            registrationId: second.registrationId,
            unitId: ids.advanced,
            completedOn: today,
            evidence: "Verified external qualification again",
            reason: "Verification complete",
          }),
        );
        await ok(
          await completionCommand(
            body(await completion(second.registrationId)),
          ),
        );
      },
    );
    await t.test(
      "transcript issuance freezes published evidence, serializes numbering and rolls back on audit failure",
      async () => {
        const complete = await academicRecord(second.id);
        assert.equal(complete.canIssue, true);
        assert.equal(complete.record.snapshot.courses[0].score, "6000");
        assert.equal(
          (
            await transcriptCommand({
              operationId: randomUUID(),
              action: "issue",
              studentId: first.id,
              fingerprint: initialRecord.record.fingerprint,
              reason: "Stale evidence",
            })
          ).status,
          409,
        );
        const body = {
          operationId: randomUUID(),
          action: "issue",
          studentId: second.id,
          fingerprint: complete.record.fingerprint,
          reason: "Private Registrar verification note",
        };
        assert.equal(
          (await transcriptCommand(body, academicAdmin.auth, { legacy: false }))
            .status,
          403,
        );
        await pool.query(
          "CREATE FUNCTION reject_transcript_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event='transcript.issue' THEN RAISE EXCEPTION 'fixture transcript audit'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_transcript_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_transcript_audit()",
        );
        try {
          assert.equal((await transcriptCommand(body)).status, 500);
        } finally {
          await pool.query(
            "DROP TRIGGER reject_transcript_audit ON audit_events; DROP FUNCTION reject_transcript_audit()",
          );
        }
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::text AS value FROM academic_transcripts WHERE school_id=$1",
              [s],
            )
          ).rows[0].value,
          "0",
        );
        assert.equal(
          (
            await pool.query(
              "SELECT next_number::text FROM transcript_heads WHERE school_id=$1",
              [s],
            )
          ).rows[0].next_number,
          "1",
        );
        const requests = [
          { ...body, operationId: randomUUID() },
          { ...body, operationId: randomUUID() },
        ];
        const responses = await Promise.all(
          requests.map((r) =>
            transcriptCommand(r, registrar.auth, { legacy: false }),
          ),
        );
        assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
        const winner = responses[0].status === 200 ? 0 : 1;
        issuedTranscript = await ok(responses[winner]);
        transcriptRequest = requests[winner];
        assert.match(issuedTranscript.number, /^TRN-\d{4}-000001$/);
        assert.equal(
          (
            await ok(
              await transcriptCommand(transcriptRequest, registrar.auth, {
                legacy: false,
              }),
            )
          ).replayed,
          true,
        );
        assert.equal(
          (
            await transcriptCommand(
              { ...transcriptRequest, reason: "Changed reason" },
              registrar.auth,
              { legacy: false },
            )
          ).status,
          409,
        );
        const own = await ok(
          await transcriptRead(issuedTranscript.id, studentB, {
            workspace: "student",
            legacy: false,
          }),
        );
        assert.equal(own.canPrint, true);
        assert.equal(own.snapshot.student.id, second.id);
        assert.equal(own.reason, undefined);
        assert.doesNotMatch(
          JSON.stringify(own),
          /Private Registrar|Amina|issued_by/,
        );
        assert.equal(
          (
            await transcriptRead(issuedTranscript.id, studentA, {
              workspace: "student",
              legacy: false,
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await api(
              ownerB,
              b.schoolId,
              "/web/academic-records/transcript/" + issuedTranscript.id,
            )
          ).status,
          404,
        );
        await assert.rejects(
          pool.query(
            "UPDATE academic_transcripts SET reason='changed' WHERE school_id=$1",
            [s],
          ),
          (e) => e.code === "23514",
        );
      },
    );
    await t.test(
      "semester closure rechecks Registrar evidence, academic graph, permissions and audit rollback",
      async () => {
        const read = async (auth = ownerA, extra = {}) =>
          api(auth, s, "/web/progression/closure", {
            ...extra,
            query: { periodId: ids.period },
          });
        let review = await ok(await read());
        assert.equal(review.ready, false);
        const currentPeriod = (
          await pool.query(
            "SELECT version,payload FROM academic_entities WHERE school_id=$1 AND id=$2",
            [s, ids.period],
          )
        ).rows[0];
        assert.equal(
          (
            await call("academics", "update", ids.period, {
              kind: "period",
              version: currentPeriod.version,
              payload: { ...currentPeriod.payload, status: "closed" },
            })
          ).status,
          409,
        );

        assert.ok(review.openChildren > 0);
        assert.equal(
          (await read(registrar.auth, { legacy: false })).status,
          403,
        );
        const body = {
          operationId: randomUUID(),
          periodId: ids.period,
          fingerprint: review.fingerprint,
          reason: "Semester closure review",
        };
        assert.equal(
          (await api(ownerA, s, "/web/progression/close", { body })).status,
          409,
        );
        const emptyId = randomUUID();
        const yearRecord = (
          await pool.query(
            "SELECT payload FROM academic_entities WHERE school_id=$1 AND id=$2",
            [s, ids.year],
          )
        ).rows[0];
        const original = (
          await pool.query(
            "SELECT payload FROM academic_entities WHERE school_id=$1 AND id=$2",
            [s, ids.period],
          )
        ).rows[0].payload;
        await pool.query(
          "INSERT INTO academic_entities(school_id,id,kind,business_key,payload) VALUES($1,$2,'period',$3,$4)",
          [
            s,
            emptyId,
            ids.year + "/99",
            {
              ...original,
              ordinal: 99,
              name: "Closure fixture semester",
              startDate: original.endDate,
              endDate: original.endDate,
              status: "open",
            },
          ],
        );
        // Use a separate year/period graph to avoid overlapping existing semesters.
        const newYear = randomUUID();
        await pool.query(
          "INSERT INTO academic_entities(school_id,id,kind,business_key,payload) VALUES($1,$2,'year',$3,$4)",
          [
            s,
            newYear,
            "closure-year",
            {
              ...yearRecord.payload,
              name: "Closure fixture year",
              code: "CLOSE",
              startDate: "2090-01-01",
              endDate: "2090-12-31",
              status: "open",
            },
          ],
        );
        await pool.query(
          "UPDATE academic_entities SET payload=$3,business_key=$4 WHERE school_id=$1 AND id=$2",
          [
            s,
            emptyId,
            {
              ...original,
              yearId: newYear,
              ordinal: 1,
              name: "Closure fixture semester",
              startDate: "2090-01-01",
              endDate: "2090-06-30",
              status: "open",
            },
            newYear + "/1",
          ],
        );
        const r = await ok(
          await api(ownerA, s, "/web/progression/closure", {
            query: { periodId: emptyId },
          }),
        );
        assert.equal(r.ready, true);
        const close = {
          operationId: randomUUID(),
          periodId: emptyId,
          fingerprint: r.fingerprint,
          reason: "Verified empty semester closure",
        };
        await pool.query(
          "CREATE FUNCTION reject_close_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event='semester.closed' THEN RAISE EXCEPTION 'fixture close audit'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_close_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_close_audit()",
        );
        try {
          assert.equal(
            (await api(ownerA, s, "/web/progression/close", { body: close }))
              .status,
            500,
          );
        } finally {
          await pool.query(
            "DROP TRIGGER reject_close_audit ON audit_events; DROP FUNCTION reject_close_audit()",
          );
        }
        assert.equal(
          (
            await pool.query(
              "SELECT payload->>'status' AS status FROM academic_entities WHERE school_id=$1 AND id=$2",
              [s, emptyId],
            )
          ).rows[0].status,
          "open",
        );
        await ok(
          await api(ownerA, s, "/web/progression/close", { body: close }),
        );
        assert.equal(
          (
            await ok(
              await api(ownerA, s, "/web/progression/close", { body: close }),
            )
          ).replayed,
          true,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT payload->>'status' AS status FROM academic_entities WHERE school_id=$1 AND id=$2",
              [s, emptyId],
            )
          ).rows[0].status,
          "closed",
        );
        await pool.query(
          "DELETE FROM academic_entities WHERE school_id=$1 AND id=ANY($2::uuid[])",
          [s, [emptyId, newYear]],
        );
      },
    );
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
        const withdrawnReview = (await progression()).records.find(
          (r) => r.id === second.registrationId,
        );
        assert.equal(withdrawnReview.ready, false);
        const completionAfterWithdrawal = await completion(
          second.registrationId,
        );
        assert.equal(completionAfterWithdrawal.ready, false);
        assert.equal(completionAfterWithdrawal.gpaHundredths, null);
        assert.equal(completionAfterWithdrawal.decision.sourceCurrent, false);
        const staleDocument = await ok(
          await transcriptRead(issuedTranscript.id),
        );
        assert.equal(staleDocument.canPrint, false);
        assert.equal(staleDocument.sourceCurrent, false);
        assert.equal(staleDocument.snapshot.courses[0].score, "6000");
        const withdrawnStudent = await ok(
          await transcriptRead(issuedTranscript.id, studentB, {
            workspace: "student",
            legacy: false,
          }),
        );
        assert.equal(withdrawnStudent.snapshot, null);
        const revoke = {
          operationId: randomUUID(),
          action: "revoke",
          transcriptId: issuedTranscript.id,
          reason: "Published evidence withdrawn for moderation",
        };
        assert.equal(
          (
            await transcriptCommand(revoke, studentB, {
              workspace: "student",
              legacy: false,
            })
          ).status,
          403,
        );
        await pool.query(
          "CREATE FUNCTION reject_revoke_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event='transcript.revoke' THEN RAISE EXCEPTION 'fixture revocation audit'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_revoke_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_revoke_audit()",
        );
        try {
          assert.equal(
            (await transcriptCommand(revoke, registrar.auth, { legacy: false }))
              .status,
            500,
          );
        } finally {
          await pool.query(
            "DROP TRIGGER reject_revoke_audit ON audit_events; DROP FUNCTION reject_revoke_audit()",
          );
        }
        assert.equal(
          (await ok(await transcriptRead(issuedTranscript.id))).status,
          "issued",
        );
        await ok(
          await transcriptCommand(revoke, registrar.auth, { legacy: false }),
        );
        assert.equal(
          (
            await ok(
              await transcriptCommand(revoke, registrar.auth, {
                legacy: false,
              }),
            )
          ).replayed,
          true,
        );
        const revoked = await ok(
          await transcriptRead(issuedTranscript.id, studentB, {
            workspace: "student",
            legacy: false,
          }),
        );
        assert.equal(revoked.status, "revoked");
        assert.equal(revoked.snapshot, null);
        assert.equal(revoked.canPrint, false);

        assert.equal(withdrawnReview.decision.current, false);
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
    await t.test(
      "real administrator, tutor and student browsers keep draft scores private and publish reviewed corrections",
      { skip: process.env.SCHOLAR_WEB_TEACHING_E2E !== "1" },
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
        async function pageFor(email, workspace) {
          const p = await browser.newPage({
            viewport: { width: 1440, height: 1050 },
          });
          await p.goto(origin);
          await p.getByLabel("Email address").fill(email);
          await p.getByLabel("Password", { exact: true }).fill(password);
          await p.getByRole("button", { name: "Sign in", exact: true }).click();
          if (workspace !== "student") {
            await p
              .getByRole("button", { name: "Teaching operations", exact: true })
              .click();
            const work = p.getByRole("region", {
              name: "Teaching operations",
              exact: true,
            });
            await expect(
              work.getByLabel("Teaching date", { exact: true }),
            ).toHaveValue(today);
            if (workspace === "admin") {
              await mkdir(resolve("dist/ui-review"), { recursive: true });
              await p.screenshot({
                path: resolve("dist/ui-review/web-16-teaching-desktop.png"),
                fullPage: true,
              });
            }
            await work
              .locator("ol.setup-steps > li")
              .filter({ hasText: "Foundation unit" })
              .getByRole("button", {
                name: "Open attendance and teaching",
                exact: true,
              })
              .click();
            await expect(
              p.getByLabel("Attendance date", { exact: true }),
            ).toHaveValue(today);
            return p;
          }
          await p
            .getByRole("button", {
              name: workspace === "student" ? "My learning" : "Teaching",
              exact: true,
            })
            .click();
          await p
            .getByRole("row")
            .filter({ hasText: "Foundation unit" })
            .getByRole("button", { name: "Open offering" })
            .click();
          return p;
        }
        const browserStudent = await admit("Browser");
        const admin = await pageFor("owner-a@admin.test", "admin");
        const policyCopy = await ok(
          await api(ownerA, s, "/web/grading-policies/commands", {
            body: {
              operationId: randomUUID(),
              action: "clone",
              policyId: completionPolicy,
              version: 2,
              policy: null,
              reason: "Prepare browser assignment review",
            },
          }),
        );
        await ok(
          await api(ownerA, s, "/web/grading-policies/commands", {
            body: {
              operationId: randomUUID(),
              action: "publish",
              policyId: policyCopy.id,
              version: 1,
              policy: null,
              reason: "Publish browser policy revision",
            },
          }),
        );
        await admin
          .getByRole("button", { name: "Completion review", exact: true })
          .click();
        const completionView = admin.getByRole("region", {
          name: "Completion review",
          exact: true,
        });
        await completionView
          .getByLabel("Published curriculum")
          .selectOption(ids.curriculum);
        await completionView
          .getByLabel("Published grading policy")
          .selectOption(policyCopy.id);
        await completionView
          .getByLabel("Assignment reason", { exact: true })
          .fill("Explicit curriculum policy revision");
        admin.once("dialog", (d) => d.accept());
        await completionView
          .getByRole("button", {
            name: "Assign curriculum policy",
            exact: true,
          })
          .click();
        await expect(completionView.getByRole("status")).toContainText(
          "Curriculum policy assigned",
        );
        await completionView
          .getByRole("button", { name: "Review Baraka Student", exact: true })
          .click();
        await expect(completionView).toContainText(
          "Evidence changed. This decision requires a fresh review.",
        );
        await completionView
          .getByLabel("Completion decision")
          .selectOption("approve");
        await completionView
          .getByLabel("Decision reason", { exact: true })
          .fill("Registrar evidence reviewed in browser");
        admin.once("dialog", (d) => d.accept());
        await completionView
          .getByRole("button", {
            name: "Record completion decision",
            exact: true,
          })
          .click();
        await expect(
          completionView
            .getByRole("status")
            .filter({ hasText: "Registrar decision recorded." }),
        ).toBeVisible();
        await expect(completionView).toContainText(
          "Decision matches current evidence.",
        );
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await admin.screenshot({
          path: resolve("dist/ui-review/web-22-completion-desktop.png"),
          fullPage: true,
        });
        const registrarPage = await browser.newPage({
          viewport: { width: 390, height: 844 },
        });
        await registrarPage.goto(origin);
        await registrarPage
          .getByLabel("Email address")
          .fill("registrar@teaching.test");
        await registrarPage
          .getByLabel("Password", { exact: true })
          .fill(password);
        await registrarPage
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await registrarPage
          .getByRole("button", { name: "Toggle navigation", exact: true })
          .click();
        await registrarPage
          .getByRole("button", { name: "Completion review", exact: true })
          .click();
        const registrarView = registrarPage.getByRole("region", {
          name: "Completion review",
          exact: true,
        });
        await expect(
          registrarView.getByRole("button", {
            name: "Assign curriculum policy",
            exact: true,
          }),
        ).toHaveCount(0);
        await registrarView
          .getByRole("button", { name: "Review Amina Student", exact: true })
          .click();
        await expect(registrarView).toContainText(
          "Evidence requires attention before approval.",
        );
        await registrarView
          .getByLabel("Decision reason", { exact: true })
          .fill("Outstanding second unit result");
        registrarPage.once("dialog", (d) => d.accept());
        await registrarView
          .getByRole("button", {
            name: "Record completion decision",
            exact: true,
          })
          .click();
        await expect(
          registrarView
            .getByRole("status")
            .filter({ hasText: "Registrar decision recorded." }),
        ).toBeVisible();
        assert.ok(
          await registrarPage.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await registrarPage.screenshot({
          path: resolve("dist/ui-review/web-22-completion-mobile.png"),
          fullPage: true,
        });
        await admin
          .getByRole("button", { name: "Student registration", exact: true })
          .click();
        await admin
          .getByRole("row")
          .filter({ hasText: "Browser Student" })
          .getByRole("button", { name: "Open student" })
          .click();
        await admin
          .locator("summary")
          .filter({ hasText: "Student portal access" })
          .click();
        await admin
          .getByLabel("Account email", { exact: true })
          .fill("browser-student@teaching.test");
        await admin
          .getByLabel("Access reason", { exact: true })
          .fill("Identity verified in browser");
        await admin.getByRole("checkbox").check();
        await admin
          .getByRole("button", { name: "Confirm student access", exact: true })
          .click();
        await expect(admin.locator(".handoff-secret")).toBeVisible();
        const token = await admin.locator(".handoff-secret").innerText();
        await ok(
          await publicPost("/web/auth/activate", {
            invitationToken: token,
            name: "Browser Student",
            password,
          }),
        );
        await admin
          .getByRole("button", {
            name: "Dismiss activation token",
            exact: true,
          })
          .click();
        await admin
          .getByRole("button", { name: "Teaching", exact: true })
          .click();
        await admin
          .getByRole("row")
          .filter({ hasText: "Foundation unit" })
          .getByRole("button", { name: "Open offering" })
          .click();
        await admin
          .getByRole("button", { name: "Withdraw publication", exact: true })
          .click();
        await admin
          .locator('textarea[name="reason"]')
          .fill("Review corrected coursework");
        await admin
          .getByRole("button", { name: "Confirm teaching change", exact: true })
          .click();
        const teacher = await pageFor("tutor@teaching.test", "tutor"),
          learner = await pageFor("alpha@teaching.test", "student");
        await learner
          .getByRole("button", { name: "My studies & fees", exact: true })
          .click();
        const portalView = learner.getByRole("region", {
          name: "Student portal",
          exact: true,
        });
        await expect(
          portalView.getByRole("heading", { name: "Receipts", exact: true }),
        ).toBeVisible();
        await expect(portalView).toContainText("KES 123.45");
        await expect(portalView).not.toContainText("Private cashier note");
        await learner.setViewportSize({ width: 390, height: 844 });
        assert.ok(
          await learner.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await learner.screenshot({
          path: resolve("dist/ui-review/web-17-student-mobile.png"),
          animations: "disabled",
          fullPage: true,
        });
        await learner.context().setOffline(true);
        await learner.evaluate(() =>
          window.dispatchEvent(new Event("offline")),
        );
        await expect(learner.getByRole("alert")).toContainText(
          "Connection lost",
        );
        await expect(
          portalView.getByRole("heading", { name: "Receipts", exact: true }),
        ).toHaveCount(0);
        await learner.context().setOffline(false);
        await learner
          .getByRole("main")
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(
          portalView.getByRole("heading", { name: "Receipts", exact: true }),
        ).toBeVisible();
        await portalView
          .getByRole("button", {
            name: "View my learning & published results",
            exact: true,
          })
          .click();
        await learner.setViewportSize({ width: 1440, height: 1050 });
        await learner
          .getByRole("row")
          .filter({ hasText: "Foundation unit" })
          .getByRole("button", { name: "Open offering", exact: true })
          .click();
        await teacher
          .getByRole("button", { name: "Teaching operations", exact: true })
          .click();
        const teachingDay = teacher.getByRole("region", {
          name: "Teaching operations",
          exact: true,
        });
        await expect(teachingDay.getByLabel("Teaching date")).toHaveValue(
          today,
        );
        const previous = new Date(today + "T12:00:00Z");
        previous.setUTCDate(previous.getUTCDate() - 1);
        const previousDay = previous.toISOString().slice(0, 10);
        await teachingDay.getByLabel("Teaching date").fill(previousDay);
        await expect(teachingDay.getByLabel("Teaching date")).toHaveValue(
          previousDay,
        );
        await teachingDay
          .getByRole("button", {
            name: /Open attendance and teaching|Review offering and requirements/,
          })
          .click();
        await expect(
          teacher.getByLabel("Attendance date", { exact: true }),
        ).toHaveValue(previousDay);
        await expect(
          teacher.getByRole("button", { name: "Mark attendance", exact: true }),
        ).toHaveCount(0);
        await teacher
          .getByRole("button", { name: "Teaching operations", exact: true })
          .click();
        await expect(teachingDay.getByLabel("Teaching date")).toHaveValue(
          previousDay,
        );
        await teachingDay
          .getByRole("button", { name: "Today", exact: true })
          .click();
        await expect(teachingDay.getByLabel("Teaching date")).toHaveValue(
          today,
        );
        await teacher.setViewportSize({ width: 390, height: 844 });
        await expect(teacher.locator(".sidebar")).toHaveCSS(
          "transform",
          "matrix(1, 0, 0, 1, -240, 0)",
        );
        await teacher.screenshot({
          path: resolve("dist/ui-review/web-16-teaching-mobile.png"),
          fullPage: true,
        });
        assert.equal(
          await teacher.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        await teacher.context().setOffline(true);
        await expect(teacher.getByRole("alert")).toContainText(
          "Connection lost",
        );
        await expect(teachingDay.getByLabel("Teaching date")).toHaveCount(0);
        await teacher.context().setOffline(false);
        await teacher
          .getByRole("main")
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(teachingDay.getByLabel("Teaching date")).toHaveValue(
          today,
        );
        await teachingDay
          .getByRole("button", {
            name: "Open attendance and teaching",
            exact: true,
          })
          .click();
        await expect(
          teacher.getByLabel("Attendance date", { exact: true }),
        ).toHaveValue(today);
        await teacher
          .getByRole("row")
          .filter({ hasText: "Amina Student" })
          .getByRole("button", { name: "Mark attendance", exact: true })
          .click();
        await teacher
          .getByLabel("Attendance status", { exact: true })
          .selectOption("late");
        await teacher
          .locator('textarea[name="reason"]')
          .fill("Teaching-day roll checked");
        await teacher
          .getByRole("button", { name: "Confirm teaching change", exact: true })
          .click();
        await teacher.setViewportSize({ width: 1440, height: 1050 });
        await expect(
          learner.getByText("Results have not been published.", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          learner.getByText("Baraka Student", { exact: true }),
        ).toHaveCount(0);
        await teacher
          .getByRole("row")
          .filter({ hasText: "Amina Student" })
          .getByRole("button", { name: "Record draft score", exact: true })
          .click();
        await teacher.getByLabel("Score", { exact: true }).fill("2.50");
        await teacher
          .locator('textarea[name="reason"]')
          .fill("Coursework correction verified");
        await teacher
          .getByRole("button", { name: "Confirm teaching change", exact: true })
          .click();
        await expect(
          teacher.getByRole("button", {
            name: "Back to offerings",
            exact: true,
          }),
        ).toBeVisible();
        await admin
          .getByRole("button", { name: "Refresh learning", exact: true })
          .click();
        await admin
          .getByRole("button", {
            name: "Review and publish results",
            exact: true,
          })
          .click();
        await admin.getByRole("checkbox").check();
        await admin
          .locator('textarea[name="reason"]')
          .fill("Reviewed complete roster and corrected scores");
        await admin
          .getByRole("button", { name: "Confirm teaching change", exact: true })
          .click();
        await expect(
          admin.getByRole("button", {
            name: "Withdraw publication",
            exact: true,
          }),
        ).toBeVisible();
        await learner
          .getByRole("button", { name: "Refresh learning", exact: true })
          .click();
        await expect(
          learner.getByText("59.05%", { exact: true }),
        ).toBeVisible();
        await expect(
          learner.getByText("Baraka Student", { exact: true }),
        ).toHaveCount(0);
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await admin.screenshot({
          path: resolve("dist/ui-review/web-06-teaching.png"),
          fullPage: true,
          animations: "disabled",
        });
        await admin
          .getByRole("button", { name: "Semester progression", exact: true })
          .click();
        const review = admin.getByRole("region", {
          name: "Semester progression",
          exact: true,
        });
        await review
          .getByLabel("Review semester", { exact: true })
          .selectOption(ids.period);
        await expect(
          review.getByRole("heading", { name: "Amina Student", exact: true }),
        ).toBeVisible();
        const card = review.locator("ul.setup-steps > li").filter({
          has: admin.getByRole("heading", {
            name: "Amina Student",
            exact: true,
          }),
        });
        await card.getByRole("button", { name: /^Review / }).click();
        await review
          .getByLabel("Decision reason")
          .fill(
            "Registrar checked published evidence; hold pending academic review",
          );
        await review
          .getByRole("button", {
            name: "Confirm progression decision",
            exact: true,
          })
          .click();
        await expect(review).toContainText(
          "Progression decision confirmed by the server.",
        );
        await expect(card).toContainText("hold pending academic review");
        await review
          .getByRole("button", { name: "Check semester closure", exact: true })
          .click();
        await expect(
          review.getByRole("region", { name: "Semester closure", exact: true }),
        ).toContainText("offerings or intakes still need closing");
        await admin.setViewportSize({ width: 390, height: 844 });
        assert.ok(
          await admin.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await admin.screenshot({
          path: resolve("dist/ui-review/web-19-progression-mobile.png"),
          fullPage: true,
          animations: "disabled",
        });
        await admin.context().setOffline(true);
        await admin.evaluate(() => window.dispatchEvent(new Event("offline")));
        await expect(admin.getByRole("alert")).toContainText("Connection lost");
        await expect(review).toHaveCount(0);
        await admin.context().setOffline(false);
        await admin
          .getByRole("main")
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(
          review.getByLabel("Review semester", { exact: true }),
        ).toBeVisible();
        await admin.setViewportSize({ width: 1440, height: 1050 });
        await admin
          .getByRole("button", { name: "Academic records", exact: true })
          .click();
        const recordsView = admin.getByRole("region", {
          name: "Academic records",
          exact: true,
        });
        const secondAcademic = await academicRecord(second.id);
        await recordsView
          .getByRole("button", {
            name:
              "Open academic record " +
              secondAcademic.record.snapshot.student.admissionNumber,
            exact: true,
          })
          .click();
        await expect(
          recordsView.getByRole("heading", {
            name: "Baraka Student",
            exact: true,
          }),
        ).toBeVisible();
        await recordsView
          .getByRole("button", {
            name: "Issue published-results transcript",
            exact: true,
          })
          .click();
        await recordsView
          .getByLabel("Transcript reason")
          .fill(
            "Registrar approved published-results transcript for student request",
          );
        await recordsView
          .getByRole("button", {
            name: "Confirm transcript action",
            exact: true,
          })
          .click();
        await expect(recordsView).toContainText(
          "Transcript issuance confirmed by the server.",
        );
        const latestAcademic = await academicRecord(second.id);
        const issued = latestAcademic.transcripts.find(
          (t) => t.status === "issued" && t.sourceCurrent,
        );
        assert.ok(issued);
        await recordsView
          .getByRole("button", {
            name: "Open transcript " + issued.number,
            exact: true,
          })
          .click();
        const transcriptView = recordsView.getByRole("article", {
          name: "Issued academic transcript",
          exact: true,
        });
        await expect(transcriptView).toContainText("60.00%");
        await expect(transcriptView).not.toContainText("Amina");
        await admin.evaluate(() => {
          window.print = () => {
            document.documentElement.dataset.transcriptPrint = "requested";
          };
        });
        await transcriptView
          .getByRole("button", { name: "Print transcript", exact: true })
          .click();
        await expect(admin.locator("html")).toHaveAttribute(
          "data-transcript-print",
          "requested",
        );
        await admin.emulateMedia({ media: "print" });
        await expect(admin.locator(".sidebar")).toBeHidden();
        await admin.pdf({
          path: resolve("dist/ui-review/web-20-transcript.pdf"),
          format: "A4",
        });
        await admin.emulateMedia({ media: "screen" });
        const studentRecordPage = await pageFor(
          "beta@teaching.test",
          "student",
        );
        await studentRecordPage
          .getByRole("button", { name: "My academic record", exact: true })
          .click();
        const studentRecords = studentRecordPage.getByRole("region", {
          name: "Academic records",
          exact: true,
        });
        await studentRecords
          .getByRole("button", {
            name: "Open transcript " + issued.number,
            exact: true,
          })
          .click();
        await expect(
          studentRecords.getByRole("article", {
            name: "Issued academic transcript",
            exact: true,
          }),
        ).toContainText("Baraka Student");
        await expect(
          studentRecords.getByRole("button", {
            name: "Revoke transcript",
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(
          studentRecords.getByRole("button", {
            name: "Issue published-results transcript",
            exact: true,
          }),
        ).toHaveCount(0);
        await studentRecordPage.setViewportSize({ width: 390, height: 844 });
        assert.ok(
          await studentRecordPage.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
        await studentRecordPage.screenshot({
          path: resolve("dist/ui-review/web-20-academic-record-mobile.png"),
          fullPage: true,
          animations: "disabled",
        });
        await studentRecordPage.context().setOffline(true);
        await studentRecordPage.evaluate(() =>
          window.dispatchEvent(new Event("offline")),
        );
        await expect(studentRecordPage.getByRole("alert")).toContainText(
          "Connection lost",
        );
        await expect(studentRecords).toHaveCount(0);
        await studentRecordPage.context().setOffline(false);
        await studentRecordPage
          .getByRole("main")
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(
          studentRecords.getByRole("heading", {
            name: "Baraka Student",
            exact: true,
          }),
        ).toBeVisible();
        await transcriptView
          .getByRole("button", { name: "Revoke transcript", exact: true })
          .click();
        await recordsView
          .getByLabel("Transcript reason")
          .fill("Replaced after Registrar verification");
        await recordsView
          .getByRole("button", {
            name: "Confirm transcript action",
            exact: true,
          })
          .click();
        await expect(recordsView).toContainText(
          "Transcript revocation confirmed by the server.",
        );
        await learner.setViewportSize({ width: 390, height: 844 });
        await learner.screenshot({
          path: resolve("dist/ui-review/web-06-student-mobile.png"),
          fullPage: true,
          animations: "disabled",
        });
        assert.equal(
          await learner.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        assert.deepEqual(
          await learner.evaluate(() => [
            localStorage.length,
            sessionStorage.length,
          ]),
          [0, 0],
        );
      },
    );
  },
);

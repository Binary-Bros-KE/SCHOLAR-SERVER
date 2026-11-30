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
  "finance preserves exact balances, tenant boundaries and immutable journal history",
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
    const finance = (
      action,
      id,
      input,
      auth = ownerA,
      school = s,
      extra = {},
    ) => call("finance", action, id, input, auth, school, extra);
    const account = async (
      person = first,
      auth = ownerA,
      school = s,
      extra = {},
    ) =>
      ok(await api(auth, school, "/web/finance/student/" + person.id, extra));
    let accountant, auditor, registrar;
    const queue = async (name, auth = ownerA, extra = {}) =>
      ok(
        await api(auth, s, "/web/work-queues", {
          ...extra,
          query: { queue: name, ...extra.query },
        }),
      );
    await t.test(
      "work queues are tenant scoped, filter by current work and reject invalid selectors",
      async () => {
        const q = await queue("billing");
        assert.equal(q.total, "2");
        assert.equal(
          q.records.some((x) => x.registration_id === first.registrationId),
          true,
        );
        assert.equal((await queue("registration")).total, "2");
        assert.equal((await queue("overdue")).total, "0");
        assert.equal((await api(ownerB, s, "/web/work-queues")).status, 403);
        assert.equal(
          (
            await ok(
              await api(ownerB, b.schoolId, "/web/work-queues", {
                query: { queue: "billing" },
              }),
            )
          ).total,
          "0",
        );
        for (const query of [
          { queue: "bad" },
          { queue: "billing", after: "bad" },
          { queue: "billing", status: "accepted" },
        ])
          assert.equal(
            (await api(ownerA, s, "/web/work-queues", { query })).status,
            400,
          );
        try {
          await pool.query(
            "UPDATE schools SET status='suspended' WHERE id=$1",
            [s],
          );
          assert.equal((await api(ownerA, s, "/web/work-queues")).status, 423);
          await pool.query(
            "UPDATE schools SET status='active',subscription_required=true WHERE id=$1",
            [s],
          );
          assert.equal((await api(ownerA, s, "/web/work-queues")).status, 423);
        } finally {
          await pool.query(
            "UPDATE schools SET status='active',subscription_required=false WHERE id=$1",
            [s],
          );
        }
      },
    );
    const journey = async (auth = ownerA, extra = {}) =>
      ok(
        await api(auth, s, "/web/journey", {
          query: { kind: "student", id: first.id },
          ...extra,
        }),
      );
    await t.test(
      "student journey follows the admitted registration before fees exist and rejects foreign selectors",
      async () => {
        const j = await journey();
        assert.equal(j.student.id, first.id);
        assert.equal(j.selectedRegistration.id, first.registrationId);
        assert.equal(j.selectedRegistration.status, "pending_registration");
        assert.equal(j.billing.matchingFees, "0");
        assert.equal(j.billing.issuedInvoices, "0");
        assert.equal((await api(ownerB, s, "/web/journey")).status, 403);
        assert.equal(
          (
            await api(ownerB, b.schoolId, "/web/journey", {
              query: { kind: "student", id: first.id },
            })
          ).status,
          404,
        );
        assert.equal(
          (
            await api(ownerA, s, "/web/journey", {
              query: {
                kind: "student",
                id: first.id,
                registrationId: second.registrationId,
              },
            })
          ).status,
          404,
        );
        assert.equal(
          (await api(ownerA, s, "/web/journey", { query: { kind: "invalid" } }))
            .status,
          400,
        );
      },
    );
    const feeId = randomUUID(),
      feePayload = {
        name: "Semester fees",
        programId: ids.program,
        periodId: ids.period,
        status: "active",
        items: [
          { code: "TUITION", description: "Tuition", amountMinor: 10005 },
          { code: "LIBRARY", description: "Library", amountMinor: 10 },
        ],
      };
    await t.test(
      "current roles, CSRF and tenant-qualified references gate finance access",
      async () => {
        const token = (
          await service.login({ email: "owner-a@admin.test", password })
        ).accessToken;
        for (const role of [
          "accountant",
          "auditor",
          "registrar",
          "reception",
          "tutor",
          "student",
        ]) {
          const email = role + "@finance.test",
            workspace = ["tutor", "student"].includes(role) ? role : "admin";
          const invite = await service.inviteWorkspace(token, s, {
            email,
            assignment: {
              workspace,
              role,
              scopeIds: role === "student" ? [first.id] : [],
            },
          });
          await service.acceptInvitation({
            invitationToken: invite.invitationToken,
            name: role,
            password,
          });
          const auth = await login(email);
          const permitted = ["accountant", "registrar"].includes(role);
          assert.equal(
            (
              await api(auth, s, "/web/work-queues", {
                legacy: false,
                workspace,
              })
            ).status,
            permitted ? 200 : 403,
          );
          if (permitted) {
            const q = await ok(
              await api(auth, s, "/web/work-queues", { legacy: false }),
            );
            assert.deepEqual(
              q.queues.map((x) => x.id),
              role === "accountant"
                ? ["billing", "overdue"]
                : ["admissions", "registration"],
            );
            assert.equal(
              (
                await api(auth, s, "/web/work-queues", {
                  legacy: false,
                  query: {
                    queue: role === "accountant" ? "admissions" : "overdue",
                  },
                })
              ).status,
              403,
            );
            if (role === "registrar")
              assert.equal(
                JSON.stringify(q).includes("outstanding_minor"),
                false,
              );
          }
          assert.equal(
            (
              await api(auth, s, "/web/journey", {
                legacy: false,
                workspace,
                query: { kind: "student", id: first.id },
              })
            ).status,
            permitted ? 200 : 403,
          );
          if (role === "accountant") {
            assert.equal(
              (
                await api(auth, s, "/web/journey", {
                  legacy: false,
                  query: { kind: "application" },
                })
              ).status,
              403,
            );
            const j = await journey(auth, { legacy: false });
            assert.equal(j.application, null);
            assert.equal(j.capabilities.admissions, false);
          }
          assert.equal(
            (await api(auth, s, "/web/reports", { legacy: false, workspace }))
              .status,
            ["accountant", "auditor", "registrar"].includes(role) ? 200 : 403,
          );
          if (role === "registrar") {
            registrar = auth;
            const j = await journey(auth, { legacy: false });
            assert.equal(j.billing, null);
            assert.equal(j.capabilities.finance, false);
            assert.equal(JSON.stringify(j).includes("invoicedMinor"), false);
          }
          assert.equal(
            (await api(auth, s, "/web/finance", { legacy: false })).status,
            ["accountant", "auditor"].includes(role) ? 200 : 403,
          );
          if (role === "accountant") accountant = auth;
          else if (role === "auditor") auditor = auth;
          else
            assert.equal(
              (
                await finance("payment.record", randomUUID(), {}, auth, s, {
                  legacy: false,
                })
              ).status,
              403,
            );
        }
        assert.equal((await api(ownerB, s, "/web/finance")).status, 403);
        assert.equal(
          (await api(ownerB, b.schoolId, "/web/finance/student/" + first.id))
            .status,
          404,
        );
        assert.equal(
          (
            await finance(
              "fee.save",
              feeId,
              { version: 0, payload: feePayload, reason: "Needs approval" },
              accountant,
              s,
              { legacy: false },
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await finance("payment.record", randomUUID(), {}, auditor, s, {
              legacy: false,
            })
          ).status,
          403,
        );
        const denied = await fetch(
          base +
            "/web/finance/commands?" +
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
        assert.equal(denied.status, 403);
        await ok(
          await finance("fee.save", feeId, {
            version: 0,
            payload: feePayload,
            reason: "Approved charges",
          }),
        );
        assert.equal(
          (
            await finance("fee.save", feeId, {
              version: 1,
              payload: { ...feePayload, name: "Rewrite activated fee" },
              reason: "Disallowed edit",
            })
          ).status,
          409,
        );
        assert.notEqual(
          (
            await finance(
              "fee.save",
              randomUUID(),
              { version: 0, payload: feePayload, reason: "Foreign references" },
              ownerB,
              b.schoolId,
            )
          ).status,
          200,
        );
      },
    );
    let invoice, payment;
    await t.test(
      "journey matches the selected program and entry period and retains current-role restrictions",
      async () => {
        assert.equal((await journey()).billing.matchingFees, "1");
        const original = (
          await pool.query(
            "SELECT payload FROM academic_entities WHERE school_id=$1 AND id=$2",
            [s, ids.year],
          )
        ).rows[0].payload;
        try {
          await pool.query(
            'UPDATE academic_entities SET payload=payload||\'{"status":"closed"}\'::jsonb WHERE school_id=$1 AND id=$2',
            [s, ids.year],
          );
          assert.equal((await journey()).billing.matchingFees, "0");
        } finally {
          await pool.query(
            "UPDATE academic_entities SET payload=$3 WHERE school_id=$1 AND id=$2",
            [s, ids.year, original],
          );
        }
        const j = await journey(registrar, { legacy: false });
        assert.equal(j.billing, null);
        const before = (
          await pool.query(
            "SELECT role FROM workspace_assignments WHERE school_id=$1 AND workspace='admin' AND user_id=(SELECT id FROM users WHERE email='accountant@finance.test')",
            [s],
          )
        ).rows[0].role;
        try {
          await pool.query(
            "UPDATE workspace_assignments SET role='reception' WHERE school_id=$1 AND workspace='admin' AND user_id=(SELECT id FROM users WHERE email='accountant@finance.test')",
            [s],
          );
          assert.equal(
            (await api(accountant, s, "/web/work-queues", { legacy: false }))
              .status,
            403,
          );
          assert.equal(
            (
              await api(accountant, s, "/web/journey", {
                legacy: false,
                query: { kind: "student", id: first.id },
              })
            ).status,
            403,
          );
        } finally {
          await pool.query(
            "UPDATE workspace_assignments SET role=$2 WHERE school_id=$1 AND workspace='admin' AND user_id=(SELECT id FROM users WHERE email='accountant@finance.test')",
            [s, before],
          );
        }
      },
    );
    await t.test(
      "duplicate-safe billing and receipts preserve exact cents and server numbers",
      async () => {
        const input = {
          registrationId: first.registrationId,
          feeId,
          feeVersion: 1,
          dueOn: end,
          reason: "Semester billing",
        };
        const responses = await Promise.all([
          finance("invoice.issue", randomUUID(), input, accountant, s, {
            legacy: false,
          }),
          finance("invoice.issue", randomUUID(), input, accountant, s, {
            legacy: false,
          }),
        ]);
        assert.deepEqual(responses.map((x) => x.status).sort(), [200, 409]);
        invoice = (await account()).invoices[0];
        assert.equal(
          (await queue("billing")).records.some(
            (x) => x.registration_id === first.registrationId,
          ),
          false,
        );
        assert.equal(invoice.amount_minor, "10015");
        assert.equal((await journey()).billing.invoicedMinor, "10015");
        assert.equal((await journey()).billing.outstandingMinor, "10015");
        assert.match(invoice.number, new RegExp("^INV-" + year + "-000001$"));
        const body = {
          operationId: randomUUID(),
          subjectId: randomUUID(),
          action: "payment.record",
          input: {
            studentId: first.id,
            amountMinor: 15000,
            method: "mobile_money",
            reference: " abc 123 ",
            paidOn: start,
            reason: "Payment received",
          },
        };
        const r = await ok(
          await api(accountant, s, "/web/finance/commands", {
            body,
            legacy: false,
          }),
        );
        payment = r.record;
        assert.equal(payment.paid_on, start);
        assert.match(payment.number, new RegExp("^RCP-" + year + "-000001$"));
        assert.equal(payment.reference, "ABC123");
        assert.deepEqual(
          await ok(
            await api(accountant, s, "/web/finance/commands", {
              body,
              legacy: false,
            }),
          ),
          r,
        );
        assert.equal(
          (
            await finance(
              "payment.record",
              randomUUID(),
              { ...body.input, reference: "AbC123" },
              accountant,
              s,
              { legacy: false },
            )
          ).status,
          409,
        );
        assert.equal(
          (
            await finance(
              "payment.record",
              randomUUID(),
              { ...body.input, amountMinor: 1.005, reference: "INVALID" },
              accountant,
              s,
              { legacy: false },
            )
          ).status,
          400,
        );
        const d = await account();
        assert.equal(d.payments[0].paid_on, start);
        assert.equal(d.summary.balance, "-4985");
        assert.equal(d.summary.outstanding, "10015");
        assert.equal(d.summary.unallocated, "15000");
        assert.equal(d.payments.length, 1);
        assert.equal(d.statement.at(-1).balance_minor, "-4985");
      },
    );
    const agedQueue = async () => {
      const {
        rows: [original],
      } = await pool.query(
        "SELECT payload FROM finance_invoices WHERE school_id=$1 AND id=$2",
        [s, invoice.id],
      );
      try {
        await pool.query(
          "UPDATE finance_invoices SET payload=jsonb_set(payload,'{dueOn}',to_jsonb(to_char((now() AT TIME ZONE 'Africa/Nairobi')::date-1,'YYYY-MM-DD'))) WHERE school_id=$1 AND id=$2",
          [s, invoice.id],
        );
        return await queue("overdue", accountant, {
          legacy: false,
          query: { search: invoice.number },
        });
      } finally {
        await pool.query(
          "UPDATE finance_invoices SET payload=$3 WHERE school_id=$1 AND id=$2",
          [s, invoice.id, original.payload],
        );
      }
    };
    await t.test(
      "overdue uses the Nairobi due-date boundary and unpaid allocation balance, including inactive students",
      async () => {
        const original = (
          await pool.query(
            "SELECT payload FROM finance_invoices WHERE school_id=$1 AND id=$2",
            [s, invoice.id],
          )
        ).rows[0].payload;
        try {
          await pool.query(
            "UPDATE finance_invoices SET payload=jsonb_set(payload,'{dueOn}',to_jsonb(to_char(now() AT TIME ZONE 'Africa/Nairobi','YYYY-MM-DD'))) WHERE school_id=$1 AND id=$2",
            [s, invoice.id],
          );
          assert.equal(
            (
              await queue("overdue", ownerA, {
                query: { search: invoice.number },
              })
            ).total,
            "0",
          );
        } finally {
          await pool.query(
            "UPDATE finance_invoices SET payload=$3 WHERE school_id=$1 AND id=$2",
            [s, invoice.id, original],
          );
        }
        const q = await agedQueue();
        assert.equal(q.total, "1");
        assert.equal(q.records[0].outstanding_minor, "10015");
        // The existing unallocated receipt must not settle the invoice.
        assert.equal((await account()).summary.unallocated, "15000");
        try {
          await pool.query(
            "UPDATE sync_records SET payload=jsonb_set(payload,'{active}','false') WHERE school_id=$1 AND entity_type='student' AND entity_id=$2",
            [s, first.id],
          );
          await pool.query(
            "UPDATE student_program_registrations SET status='withdrawn' WHERE school_id=$1 AND id=$2",
            [s, first.registrationId],
          );
          assert.equal((await agedQueue()).total, "1");
        } finally {
          await pool.query(
            "UPDATE sync_records SET payload=jsonb_set(payload,'{active}','true') WHERE school_id=$1 AND entity_type='student' AND entity_id=$2",
            [s, first.id],
          );
          await pool.query(
            "UPDATE student_program_registrations SET status='pending_registration' WHERE school_id=$1 AND id=$2",
            [s, first.registrationId],
          );
        }
      },
    );
    let allocation;
    await t.test(
      "allocation is concurrency-safe, cannot cross students, and does not alter control balance",
      async () => {
        const input = {
          paymentId: payment.id,
          invoiceId: invoice.id,
          paymentVersion: 1,
          invoiceVersion: 1,
          amountMinor: 10015,
          reason: "Settle invoice",
        };
        const results = await Promise.all([
          finance("allocation.create", randomUUID(), input, accountant, s, {
            legacy: false,
          }),
          finance("allocation.create", randomUUID(), input, accountant, s, {
            legacy: false,
          }),
        ]);
        assert.deepEqual(results.map((x) => x.status).sort(), [200, 409]);
        let d = await account();
        allocation = d.allocations[0];
        assert.equal(d.summary.outstanding, "0");
        assert.equal((await journey()).billing.outstandingMinor, "0");
        assert.equal((await journey()).billing.allocatedMinor, "10015");
        assert.equal((await agedQueue()).total, "0");
        assert.equal(d.summary.unallocated, "4985");
        assert.equal(d.summary.balance, "-4985");
        assert.equal(d.statement.length, 2);
        assert.equal(
          (
            await finance(
              "payment.reverse",
              payment.id,
              { version: 2, reason: "Unauthorized reversal" },
              accountant,
              s,
              { legacy: false },
            )
          ).status,
          403,
        );
        assert.equal(
          (
            await finance("payment.reverse", payment.id, {
              version: 2,
              reason: "Allocated receipt",
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await finance("invoice.reverse", invoice.id, {
              version: 2,
              reason: "Allocated invoice",
            })
          ).status,
          409,
        );
        const foreignInvoice = (
          await ok(
            await finance("invoice.issue", randomUUID(), {
              registrationId: second.registrationId,
              feeId,
              feeVersion: 1,
              dueOn: end,
              reason: "Second student invoice",
            }),
          )
        ).record;
        assert.equal(
          (
            await finance(
              "allocation.create",
              randomUUID(),
              {
                ...input,
                invoiceId: foreignInvoice.id,
                invoiceVersion: 1,
                paymentVersion: 2,
                amountMinor: 1,
              },
              accountant,
              s,
              { legacy: false },
            )
          ).status,
          409,
        );
        await ok(
          await finance("allocation.void", allocation.id, {
            version: 1,
            reason: "Correct allocation",
          }),
        );
        d = await account();
        assert.equal(d.summary.outstanding, "10015");
        assert.equal(d.summary.unallocated, "15000");
        assert.equal(d.allocations[0].status, "voided");
        assert.equal((await agedQueue()).records[0].outstanding_minor, "10015");
      },
    );
    await t.test(
      "linked reversals restore balances while retaining immutable original journals",
      async () => {
        let d = await account();
        await ok(
          await finance("payment.reverse", payment.id, {
            version: d.payments[0].version,
            reason: "Receipt entered against wrong payment",
          }),
        );
        d = await account();
        assert.equal(d.summary.balance, "10015");
        assert.equal(d.payments[0].status, "reversed");
        await ok(
          await finance("invoice.reverse", invoice.id, {
            version: d.invoices[0].version,
            reason: "Cancel incorrect bill",
          }),
        );
        d = await account();
        assert.equal(d.summary.balance, "0");
        assert.equal((await journey()).billing.issuedInvoices, "0");
        assert.equal((await journey()).billing.invoicedMinor, "0");
        assert.equal((await agedQueue()).total, "0");
        assert.equal(
          (await queue("billing")).records.some(
            (x) => x.registration_id === first.registrationId,
          ),
          true,
        );
        assert.equal(d.summary.outstanding, "0");
        assert.equal(d.statement.length, 4);
        assert.equal(
          (
            await finance("payment.reverse", payment.id, {
              version: d.payments[0].version,
              reason: "Second reversal",
            })
          ).status,
          409,
        );
        const sums = (
          await pool.query(
            "SELECT journal_id,sum(movement_minor)::text AS balance FROM finance_entries WHERE school_id=$1 GROUP BY journal_id",
            [s],
          )
        ).rows;
        assert.ok(sums.length >= 5);
        assert.ok(sums.every((x) => x.balance === "0"));
        await assert.rejects(
          pool.query(
            "UPDATE finance_entries SET movement_minor=1 WHERE school_id=$1",
            [s],
          ),
          /immutable/,
        );
        const journal = d.statement[0].id;
        await assert.rejects(
          pool.query(
            "INSERT INTO finance_entries(school_id,journal_id,account,movement_minor) VALUES($1,$2,'bank',1)",
            [s, journal],
          ),
          /sealed/,
        );
        const c = await pool.connect();
        try {
          await c.query("BEGIN");
          const j = randomUUID();
          await c.query(
            "INSERT INTO finance_journals(school_id,id,student_id,kind,source_id,entry_date,description,created_by) VALUES($1,$2,$3,'invoice',$4,$5,'invalid balance',$6)",
            [s, j, first.id, randomUUID(), start, a.ownerId],
          );
          await c.query(
            "INSERT INTO finance_entries(school_id,journal_id,account,movement_minor) VALUES($1,$2,'student_control',1)",
            [s, j],
          );
          await assert.rejects(c.query("COMMIT"), /unbalanced/);
          await c.query("ROLLBACK");
        } finally {
          await c.query("ROLLBACK");
          c.release();
        }
      },
    );
    await t.test(
      "audit failure rolls back receipt, numbering, journal and idempotency receipt together",
      async () => {
        const before = (
          await pool.query(
            "SELECT next_receipt::text,revision::text FROM finance_heads WHERE school_id=$1",
            [s],
          )
        ).rows[0];
        await pool.query(
          "CREATE FUNCTION reject_finance_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event LIKE 'finance.%' THEN RAISE EXCEPTION 'audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_finance_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION reject_finance_audit()",
        );
        const operationId = randomUUID(),
          body = {
            operationId,
            subjectId: randomUUID(),
            action: "payment.record",
            input: {
              studentId: first.id,
              amountMinor: 100,
              method: "cash",
              reference: "ROLLBACK",
              paidOn: start,
              reason: "Rollback check",
            },
          };
        assert.equal(
          (await api(ownerA, s, "/web/finance/commands", { body })).status,
          500,
        );
        await pool.query(
          "DROP TRIGGER reject_finance_audit ON audit_events; DROP FUNCTION reject_finance_audit()",
        );
        assert.deepEqual(
          (
            await pool.query(
              "SELECT next_receipt::text,revision::text FROM finance_heads WHERE school_id=$1",
              [s],
            )
          ).rows[0],
          before,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*)::int AS count FROM finance_commands WHERE school_id=$1 AND operation_id=$2",
              [s, operationId],
            )
          ).rows[0].count,
          0,
        );
        await ok(await api(ownerA, s, "/web/finance/commands", { body }));
        assert.equal(
          (await account()).payments.filter((x) => x.reference === "ROLLBACK")
            .length,
          1,
        );
      },
    );
    await t.test(
      "real browser creates fees, issues an invoice, records and allocates a payment and prints a receipt",
      { skip: process.env.SCHOLAR_WEB_FINANCE_E2E !== "1" },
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
        const aged = (await account(second)).invoices.find(
          (x) => x.status === "issued",
        );
        await pool.query(
          "UPDATE finance_invoices SET payload=jsonb_set(payload,'{dueOn}',to_jsonb(to_char((now() AT TIME ZONE 'Africa/Nairobi')::date-1,'YYYY-MM-DD'))) WHERE school_id=$1 AND id=$2",
          [s, aged.id],
        );
        cleanup.push(() =>
          pool.query(
            "UPDATE finance_invoices SET payload=$3 WHERE school_id=$1 AND id=$2",
            [s, aged.id, aged.payload],
          ),
        );
        await page
          .getByRole("button", { name: "Work queues", exact: true })
          .click();
        const queues = page.getByRole("region", {
          name: "Work queues",
          exact: true,
        });
        await queues
          .getByLabel("Queue", { exact: true })
          .selectOption("billing");
        await queues.getByLabel("Search queue", { exact: true }).fill("Amina");
        await queues
          .getByRole("button", { name: "Search", exact: true })
          .click();
        await expect(queues.getByRole("status")).toContainText(
          "1 matching item",
        );
        await queues
          .getByRole("row")
          .filter({ hasText: "Amina Student" })
          .getByRole("button", { name: "Open journey", exact: true })
          .click();
        await expect(page.getByLabel("Program journey")).toHaveValue(
          first.registrationId,
        );
        await page
          .getByRole("button", { name: "Work queues", exact: true })
          .click();
        await expect(queues.getByLabel("Search queue")).toHaveValue("Amina");
        await queues
          .getByRole("button", { name: "Clear filters", exact: true })
          .click();
        await queues
          .getByLabel("Queue", { exact: true })
          .selectOption("overdue");
        await expect(
          queues.getByRole("cell", { name: aged.number, exact: false }),
        ).toBeVisible();
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await page.screenshot({
          path: resolve("dist/ui-review/web-15-queues-desktop.png"),
          fullPage: true,
        });
        await queues
          .getByRole("row")
          .filter({ hasText: aged.number })
          .getByRole("button", { name: "Review invoice", exact: true })
          .click();
        await expect(
          page
            .getByRole("row")
            .filter({ hasText: aged.number })
            .getByText("Selected from Work queues", { exact: true }),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Work queues", exact: true })
          .click();
        await expect(queues.getByLabel("Queue", { exact: true })).toHaveValue(
          "overdue",
        );
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(page.locator(".sidebar")).toHaveCSS(
          "transform",
          "matrix(1, 0, 0, 1, -240, 0)",
        );
        await page.screenshot({
          path: resolve("dist/ui-review/web-15-queues-mobile.png"),
          fullPage: true,
        });
        await queues
          .getByRole("button", { name: "Review invoice", exact: true })
          .click();
        await expect(
          page.getByText("Selected from Work queues", { exact: true }),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Toggle navigation", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Work queues", exact: true })
          .click();
        await expect(queues.getByLabel("Queue", { exact: true })).toHaveValue(
          "overdue",
        );
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        await page.context().setOffline(true);
        await expect(page.getByRole("alert")).toContainText("Connection lost");
        await expect(queues.getByLabel("Queue", { exact: true })).toHaveCount(
          0,
        );
        await page.context().setOffline(false);
        await page
          .getByRole("main")
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(queues.getByLabel("Queue", { exact: true })).toHaveValue(
          "overdue",
        );
        await page.setViewportSize({ width: 1440, height: 1050 });
        await page
          .getByRole("button", { name: "Student journey", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Admitted students", exact: true })
          .click();
        const journeyPanel = page.getByRole("region", {
          name: "Student journey",
          exact: true,
        });
        await journeyPanel
          .getByRole("row")
          .filter({ hasText: "Amina Student" })
          .getByRole("button", { name: "Follow journey" })
          .click();
        await expect(journeyPanel.getByLabel("Program journey")).toHaveValue(
          first.registrationId,
        );
        await expect(
          journeyPanel.getByText("3. Initial billing", { exact: true }),
        ).toBeVisible();
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await page.screenshot({
          path: resolve("dist/ui-review/web-14-journey-desktop.png"),
          fullPage: true,
        });
        await journeyPanel
          .getByRole("button", { name: "Review student account", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Issue invoice", exact: true }),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Issue invoice", exact: true })
          .click();
        await expect(
          page.getByLabel("Program registration", { exact: true }),
        ).toHaveValue(first.registrationId);
        await page
          .getByRole("button", { name: "Student journey", exact: true })
          .click();
        await expect(journeyPanel.getByLabel("Program journey")).toHaveValue(
          first.registrationId,
        );
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(page.locator(".sidebar")).toHaveCSS(
          "transform",
          "matrix(1, 0, 0, 1, -240, 0)",
        );
        await page.screenshot({
          path: resolve("dist/ui-review/web-14-journey-mobile.png"),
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
        await expect(journeyPanel.getByLabel("Program journey")).toHaveCount(0);
        await page.context().setOffline(false);
        await page
          .getByRole("main")
          .getByRole("button", { name: "Refresh", exact: true })
          .click();
        await expect(journeyPanel.getByLabel("Program journey")).toHaveValue(
          first.registrationId,
        );
        await page.setViewportSize({ width: 1440, height: 1050 });
        await page
          .getByRole("button", { name: "Finance", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Fee structures", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Create fee structure", exact: true })
          .click();
        await page.getByLabel("Fee structure name").fill("Browser charges");
        await page
          .getByLabel("Program", { exact: true })
          .selectOption(ids.program);
        await page
          .getByLabel("Academic period", { exact: true })
          .selectOption(ids.period);
        await page.locator('select[name="status"]').selectOption("active");
        await page.getByLabel("Charge code", { exact: true }).fill("EXAM");
        await page
          .getByLabel("Description", { exact: true })
          .fill("Examination fee");
        await page.getByLabel("Amount (KES)", { exact: true }).fill("250.05");
        await page.locator('textarea[name="reason"]').fill("Charges approved");
        await page
          .getByRole("button", { name: "Confirm finance change", exact: true })
          .click();
        await expect(
          page.getByRole("cell", { name: "Browser charges", exact: true }),
        ).toBeVisible();
        const uiFee = (
          await ok(await api(ownerA, s, "/web/finance"))
        ).records.find((x) => x.payload.name === "Browser charges");
        await page
          .getByRole("button", { name: "Student accounts", exact: true })
          .click();
        await page
          .getByRole("row")
          .filter({ hasText: "Amina Student" })
          .getByRole("button", { name: "Open account" })
          .click();
        await page
          .getByRole("button", { name: "Issue invoice", exact: true })
          .click();
        await page
          .getByLabel("Program registration", { exact: true })
          .selectOption(first.registrationId);
        await page
          .getByLabel("Fee structure", { exact: true })
          .selectOption(uiFee.id);
        await page.locator('textarea[name="reason"]').fill("Browser invoice");
        await page
          .getByRole("button", { name: "Confirm finance change", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Record payment", exact: true }),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Record payment", exact: true })
          .click();
        await page.getByLabel("Amount (KES)", { exact: true }).fill("250.05");
        await page
          .getByLabel("Transaction / cash voucher reference", { exact: true })
          .fill("UI-CASH-001");
        await page
          .locator('textarea[name="reason"]')
          .fill("Cash received and counted");
        let dropped = false;
        await page.route("**/web/finance/commands?*", async (route) => {
          if (!dropped) {
            dropped = true;
            await route.fetch();
            await route.abort("failed");
          } else await route.continue();
        });
        await page
          .getByRole("button", { name: "Confirm finance change", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Retry last request", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Record payment", exact: true }),
        ).toBeVisible();
        let d = await account();
        assert.equal(
          d.payments.filter((x) => x.reference === "UI-CASH-001").length,
          1,
        );
        const receipt = d.payments.find((x) => x.reference === "UI-CASH-001"),
          bill = d.invoices.find((x) => x.fee_id === uiFee.id);
        await page
          .getByRole("button", { name: "Allocate payment", exact: true })
          .click();
        await page
          .getByLabel("Receipt", { exact: true })
          .selectOption(receipt.id);
        await page.getByLabel("Invoice", { exact: true }).selectOption(bill.id);
        await page.getByLabel("Amount (KES)", { exact: true }).fill("250.05");
        await page
          .locator('textarea[name="reason"]')
          .fill("Settle examination invoice");
        await page
          .getByRole("button", { name: "Confirm finance change", exact: true })
          .click();
        await expect(
          page.getByRole("button", { name: "Record payment", exact: true }),
        ).toBeVisible();
        await mkdir(resolve("dist/ui-review"), { recursive: true });
        await page.screenshot({
          path: resolve("dist/ui-review/web-05-finance.png"),
          fullPage: true,
          animations: "disabled",
        });
        await page
          .getByRole("row")
          .filter({ hasText: "UI-CASH-001" })
          .getByRole("button", { name: "View receipt", exact: true })
          .click();
        await expect(
          page.getByRole("heading", {
            name: "Payment receipt " + receipt.number,
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          page.getByText(
            "Date received: " +
              new Intl.DateTimeFormat("en-CA", {
                timeZone: "Africa/Nairobi",
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
              }).format(new Date()),
            { exact: true },
          ),
        ).toBeVisible();
        await page.emulateMedia({ media: "print" });
        await expect(page.locator(".sidebar")).toBeHidden();
        await page.pdf({
          path: resolve("dist/ui-review/web-05-receipt.pdf"),
          format: "A4",
        });
        await page.emulateMedia({ media: "screen" });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.screenshot({
          path: resolve("dist/ui-review/web-05-receipt-mobile.png"),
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
        await page.reload();
        await page
          .getByRole("button", { name: "Toggle navigation", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Finance", exact: true })
          .click();
        await page
          .getByRole("row")
          .filter({ hasText: "Amina Student" })
          .getByRole("button", { name: "Open account" })
          .click();
        d = await account();
        assert.equal(
          d.invoices.find((x) => x.id === bill.id).outstanding_minor,
          "0",
        );
      },
    );
    await t.test(
      "operational totals reconcile with the exact student control ledger",
      async () => {
        const res = await api(ownerA, s, "/web/operations/report");
        assert.equal(res.status, 200);
        const report = await res.json();
        const control = (
          await pool.query(
            "SELECT COALESCE(sum(movement_minor),0)::text AS value FROM finance_entries WHERE school_id=$1 AND account='student_control'",
            [s],
          )
        ).rows[0].value;
        assert.equal(report.net_minor, control);
        assert.equal(
          BigInt(report.outstanding_minor) - BigInt(report.unallocated_minor),
          BigInt(control),
        );
        assert.equal(report.ledger_difference_minor, "0");
      },
    );
    await t.test(
      "institution reports use live allocations and enrollment while keeping academic and financial scopes separate",
      async () => {
        const report = async (kind, query = {}) =>
          ok(
            await api(ownerA, s, "/web/reports", { query: { kind, ...query } }),
          );
        const debt = await report("debt"),
          credit = await report("credit"),
          enrollment = await report("enrollment");
        const totals = await (
          await api(ownerA, s, "/web/operations/report")
        ).json();
        assert.equal(debt.remainingMinor, totals.outstanding_minor);
        assert.equal(credit.remainingMinor, totals.unallocated_minor);
        assert.equal(debt.reconciliation.controlDifference, "0");
        assert.equal(debt.reconciliation.ledger_difference, "0");
        assert.equal(debt.reconciliation.unbalanced_journals, "0");
        assert.equal(debt.reconciliation.invalid_allocations, "0");
        assert.equal(enrollment.reconciliation, null);
        assert.ok(
          enrollment.records.some((x) => x.id === first.registrationId),
        );
        assert.ok(enrollment.records.every((x) => x.amountMinor === null));
        for (const row of debt.records) {
          assert.ok(BigInt(row.remainingMinor) > 0n);
          assert.ok(row.overdueDays >= 0);
        }
        const overdue = await report("debt", { status: "overdue" });
        assert.ok(overdue.records.every((x) => x.dueOn < overdue.schoolDay));
        const today = await report("debt", { status: "current" });
        assert.ok(today.records.every((x) => x.dueOn >= today.schoolDay));
        assert.equal(
          (
            await api(registrar, s, "/web/reports", {
              legacy: false,
              query: { kind: "debt" },
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await api(accountant, s, "/web/reports", {
              legacy: false,
              query: { kind: "enrollment" },
            })
          ).status,
          403,
        );
      },
    );
    await t.test(
      "complete database backup and isolated restore",
      { skip: process.env.SCHOLAR_RECOVERY_E2E !== "1" },
      async (t) => {
        const { verifyRecovery } = await import("./recovery-fixture.js");
        await verifyRecovery(t, pool);
      },
    );
  },
);

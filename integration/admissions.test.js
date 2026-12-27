import { createApp } from "../src/app.js";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { mkdir, copyFile } from "node:fs/promises";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate, loadMigrations } from "../src/database.js";
import { createService } from "../src/service.js";
import { createOfflineSigner } from "../src/offline-signer.js";
import { members } from "./member-fixture.js";

test(
  "admissions lifecycle, atomic conversion and scoped authorization",
  { timeout: 300000 },
  async (t) => {
    const { pool, directory, cleanup } = await postgresFixture(t);
    await migrate(pool, (await loadMigrations()).slice(0, 7));
    const service = createService(pool, {
        offlineSigner: createOfflineSigner(),
      }),
      password = "Scholar Admissions Test Password!";
    const school = await service.provision({
      schoolName: "Admission Institute",
      email: "owner@admission.test",
      name: "Owner",
      password,
    });
    const s = school.schoolId,
      token = (await service.login({ email: "owner@admission.test", password }))
        .accessToken;
    const ids = Object.fromEntries(
      [
        "campus",
        "department",
        "program",
        "curriculum",
        "year",
        "period",
        "intake",
        "cohort",
        "nextIntake",
      ].map((k) => [k, randomUUID()]),
    );
    const payloads = {
      campus: { code: "MAIN", name: "Main", status: "active" },
      department: { code: "ICT", name: "ICT", status: "active" },
      program: {
        code: "DICT",
        name: "Diploma in ICT",
        departmentId: ids.department,
        awardType: "diploma",
        mode: "full_time",
        status: "active",
      },
      curriculum: {
        programId: ids.program,
        versionNumber: 1,
        name: "ICT 2026",
        semesterCount: 2,
        units: [],
        status: "published",
      },
      year: {
        name: "2026",
        startDate: "2026-01-01",
        endDate: "2026-12-31",
        status: "open",
      },
      period: {
        yearId: ids.year,
        name: "Semester 2",
        ordinal: 2,
        kind: "semester",
        startDate: "2026-07-01",
        endDate: "2026-12-31",
        status: "open",
      },
      intake: {
        code: "NOV",
        name: "November intake",
        programId: ids.program,
        curriculumId: ids.curriculum,
        entryPeriodId: ids.period,
        campusId: ids.campus,
        startDate: "2026-11-01",
        admissionsOpen: null,
        admissionsClose: null,
        status: "open",
      },
      cohort: {
        code: "A",
        name: "Cohort A",
        intakeId: ids.intake,
        capacity: 10,
        status: "active",
      },
    };
    for (const [kind, p] of Object.entries(payloads))
      await pool.query(
        "INSERT INTO academic_entities(school_id,id,kind,business_key,payload) VALUES($1,$2,$3,$4,$5)",
        [s, ids[kind], kind, kind, p],
      );
    await pool.query(
      "INSERT INTO academic_entities(school_id,id,kind,business_key,payload) VALUES($1,$2,'intake','NEXT',$3)",
      [
        s,
        ids.nextIntake,
        { ...payloads.intake, code: "NEXT", name: "Next intake" },
      ],
    );
    await pool.query("INSERT INTO academic_heads(school_id) VALUES($1)", [s]);
    const before = (
      await pool.query("SELECT count(*) FROM sync_records WHERE school_id=$1", [
        s,
      ])
    ).rows[0].count;
    await migrate(pool);
    assert.equal(
      (
        await pool.query(
          "SELECT count(*) FROM sync_records WHERE school_id=$1",
          [s],
        )
      ).rows[0].count,
      before,
    );
    const call = (
      action,
      subjectId,
      input,
      operationId = randomUUID(),
      actor = token,
      context = {},
    ) =>
      service.admissionCommand(actor, s, context, {
        action,
        subjectId,
        input,
        operationId,
      });
    const dir = () => service.admissionDirectory(token, s, {});
    const get = async (id) => (await dir()).records.find((q) => q.id === id);
    const applicant = (name = "Brian", intakeId = ids.intake) => ({
      firstName: name,
      lastName: "Mwangi",
      birthDate: "2002-01-03",
      email: name.toLowerCase() + "@applicant.test",
      phone: "0700000000",
      intakeId,
      cohortId: intakeId === ids.intake ? ids.cohort : null,
    });
    const create = async (name) =>
      (await call("create", randomUUID(), { applicant: applicant(name) }))
        .record;
    const transition = async (r, state) =>
      (
        await call("transition", r.id, {
          version: r.version,
          state,
          reason: "Institution review decision",
          offerExpiresOn: state === "offered" ? "2099-12-31" : null,
        })
      ).record;
    const accept = async (r) => {
      r = await transition(r, "submitted");
      r = await transition(r, "under_review");
      r = (
        await call("document", r.id, {
          version: r.version,
          code: "ID",
          verified: true,
          evidence: "Physical original inspected at reception",
        })
      ).record;
      r = await transition(r, "offered");
      return transition(r, "accepted");
    };
    const admitInput = async (r) => ({
      version: r.version,
      duplicateIds: (
        await service.admissionDuplicates(token, s, {}, r.id)
      ).candidates.map((q) => q.id),
      existingStudentId: null,
      reason: "Reviewed identity and originals; new learner",
    });
    await t.test(
      "intake checklists are explicit and application snapshots survive policy changes",
      async () => {
        await assert.rejects(
          create("Unconfigured"),
          /CHECKLIST_NOT_CONFIGURED/,
        );
        for (const id of [ids.intake, ids.nextIntake])
          await call("policy", id, {
            version: 0,
            documents: [
              { code: "ID", name: "Identity original", required: true },
            ],
          });
        const r = await create("Snapshot");
        await call("policy", ids.intake, {
          version: 1,
          documents: [
            { code: "ID", name: "Identity original", required: true },
            { code: "CERT", name: "Academic certificate", required: true },
          ],
        });
        assert.equal((await get(r.id)).payload.documents.length, 1);
        await call("policy", ids.intake, {
          version: 2,
          documents: [
            { code: "ID", name: "Identity original", required: true },
          ],
        });
      },
    );
    await t.test(
      "enquiry conversion and explicit offer expiry/reopening preserve decisions",
      async () => {
        let r = (
          await call("create", randomUUID(), {
            applicant: applicant("Enquiry"),
            initialState: "enquiry",
          })
        ).record;
        assert.equal(r.payload.state, "enquiry");
        r = await transition(r, "draft");
        r = await transition(r, "submitted");
        r = await transition(r, "under_review");
        r = await transition(r, "offered");
        await pool.query(
          "UPDATE admission_applications SET payload=jsonb_set(payload,'{offerExpiresOn}','\"2000-01-01\"') WHERE school_id=$1 AND id=$2",
          [s, r.id],
        );
        r = await get(r.id);
        await assert.rejects(transition(r, "accepted"), /NOT_SATISFIED/);
        r = await transition(r, "expired");
        r = await transition(r, "under_review");
        r = await transition(r, "offered");
        assert.equal(r.payload.state, "offered");
        assert.ok(r.payload.history.some((q) => q.state === "expired"));
      },
    );
    let converted;
    await t.test(
      "conditions and originals gate conversion; retries and two devices create one student",
      async () => {
        let r = await create("Brian");
        r = await transition(r, "submitted");
        r = await transition(r, "under_review");
        r = (
          await call("conditions", r.id, {
            version: r.version,
            conditions: [
              {
                text: "Present prior transcript",
                satisfied: false,
                evidence: null,
              },
            ],
          })
        ).record;
        r = await transition(r, "offered");
        await assert.rejects(transition(r, "accepted"), /NOT_SATISFIED/);
        r = (
          await call("conditions", r.id, {
            version: r.version,
            conditions: [
              {
                text: "Present prior transcript",
                satisfied: true,
                evidence: "Original transcript inspected",
              },
            ],
          })
        ).record;
        r = await transition(r, "accepted");
        await assert.rejects(
          call("admit", r.id, await admitInput(r)),
          /REQUIREMENTS_INCOMPLETE/,
        );
        r = (
          await call("document", r.id, {
            version: r.version,
            code: "ID",
            verified: true,
            evidence: "Original ID inspected",
          })
        ).record;
        const input = await admitInput(r),
          op = randomUUID();
        const results = await Promise.allSettled([
          call("admit", r.id, input, op),
          call("admit", r.id, input),
        ]);
        assert.equal(results.filter((q) => q.status === "fulfilled").length, 1);
        converted = (await get(r.id)).payload.conversion;
        const receipt = await call("admit", r.id, input, op);
        assert.equal(
          receipt.record.payload.conversion.studentId,
          converted.studentId,
        );
        assert.match(converted.admissionNumber, /^SCH-\d{4}-\d{6}$/);
        assert.equal(
          (
            await pool.query(
              "SELECT count(*) FROM student_program_registrations WHERE school_id=$1 AND application_id=$2",
              [s, r.id],
            )
          ).rows[0].count,
          "1",
        );
        const wire = (
          await pool.query(
            "SELECT record FROM sync_changes WHERE school_id=$1 AND record->>'entityId'=$2",
            [s, converted.studentId],
          )
        ).rows;
        assert.equal(wire.length, 1);
        assert.equal(wire[0].record.entityType, "student");
        assert.equal(wire[0].record.payload.firstName, "Brian");
        await assert.rejects(
          call("admit", r.id, { ...input, reason: "Changed" }, op),
          /OPERATION_REUSED/,
        );
      },
    );
    await t.test(
      "duplicate review refresh, explicit existing student link and no duplicate same-intake registration",
      async () => {
        let r = await accept(await create("Brian"));
        await assert.rejects(
          call("admit", r.id, {
            version: r.version,
            duplicateIds: [],
            existingStudentId: null,
            reason: "Reviewed",
          }),
          /DUPLICATE_REVIEW_CHANGED/,
        );
        const input = await admitInput(r);
        input.existingStudentId = converted.studentId;
        await assert.rejects(call("admit", r.id, input), /ALREADY_REGISTERED/);
        const studentId = randomUUID();
        await pool.query(
          "INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) VALUES($1,'student',$2,1,$3)",
          [
            s,
            studentId,
            {
              admissionNumber: "OLD-1",
              firstName: "Legacy",
              lastName: "Mwangi",
              birthDate: "2002-01-03",
              active: true,
            },
          ],
        );
        r = await accept(await create("Legacy"));
        const next = await admitInput(r);
        next.existingStudentId = studentId;
        const result = await call("admit", r.id, next);
        assert.equal(result.record.payload.conversion.studentId, studentId);
        assert.equal(result.record.payload.conversion.admissionNumber, "OLD-1");
      },
    );
    await t.test(
      "deferral, request information, rejection and withdrawal preserve history",
      async () => {
        let r = await create("Deferred");
        r = await transition(r, "submitted");
        r = await transition(r, "under_review");
        r = await transition(r, "awaiting_information");
        const newId = randomUUID();
        await call("defer", r.id, {
          version: r.version,
          intakeId: ids.nextIntake,
          cohortId: null,
          reason: "Applicant requested next intake",
          newApplicationId: newId,
        });
        assert.equal((await get(r.id)).payload.state, "deferred");
        assert.equal((await get(newId)).payload.previousApplicationId, r.id);
        assert.equal((await get(newId)).payload.documents[0].verified, false);
        r = await create("Rejected");
        r = await transition(r, "submitted");
        r = await transition(r, "under_review");
        r = await transition(r, "rejected");
        assert.ok(r.payload.history.at(-1).reason);
        await assert.rejects(transition(r, "offered"), /INVALID_TRANSITION/);
        r = await transition(await create("Withdrawn"), "withdrawn");
        assert.equal(r.payload.state, "withdrawn");
      },
    );
    await t.test(
      "audit failure rolls back numbering, student sync, registration and application together",
      async () => {
        const r = await accept(await create("Rollback")),
          input = await admitInput(r);
        const before = (
          await pool.query(
            "SELECT next_number::text FROM admission_heads WHERE school_id=$1",
            [s],
          )
        ).rows[0].next_number;
        await pool.query(
          "CREATE FUNCTION fail_admission_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event='admissions.admit' THEN RAISE EXCEPTION 'test audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_admission_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_admission_audit()",
        );
        await assert.rejects(call("admit", r.id, input), /audit failure/);
        await pool.query(
          "DROP TRIGGER fail_admission_audit ON audit_events; DROP FUNCTION fail_admission_audit()",
        );
        assert.equal((await get(r.id)).payload.state, "accepted");
        assert.equal(
          (
            await pool.query(
              "SELECT next_number::text FROM admission_heads WHERE school_id=$1",
              [s],
            )
          ).rows[0].next_number,
          before,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT count(*) FROM sync_records WHERE school_id=$1 AND entity_type='student' AND payload->>'firstName'='Rollback'",
              [s],
            )
          ).rows[0].count,
          "0",
        );
      },
    );
    await t.test(
      "version/cursor conflicts, capacity and academic changes are rechecked",
      async () => {
        let r = await accept(await create("Capacity"));
        await pool.query(
          "UPDATE academic_entities SET payload=jsonb_set(payload,'{capacity}','1') WHERE school_id=$1 AND id=$2",
          [s, ids.cohort],
        );
        await assert.rejects(
          call("admit", r.id, await admitInput(r)),
          /COHORT_FULL/,
        );
        await pool.query(
          "UPDATE academic_entities SET payload=jsonb_set(payload,'{capacity}','10') WHERE school_id=$1 AND id=$2",
          [s, ids.cohort],
        );
        const revision = (await dir()).revision;
        await create("Revision");
        await assert.rejects(
          service.admissionDirectory(token, s, {}, { revision }),
          /CATALOG_CHANGED/,
        );
        await assert.rejects(
          call("edit", r.id, {
            version: r.version - 1,
            applicant: applicant("Capacity"),
          }),
          /STALE/,
        );
        await pool.query(
          "UPDATE academic_entities SET payload=jsonb_set(payload,'{status}','\"closed\"') WHERE school_id=$1 AND id=$2",
          [s, ids.intake],
        );
        await assert.rejects(
          call("admit", r.id, await admitInput(r)),
          /INTAKE_NOT_OPEN/,
        );
        await pool.query(
          "UPDATE academic_entities SET payload=jsonb_set(payload,'{status}','\"open\"') WHERE school_id=$1 AND id=$2",
          [s, ids.intake],
        );
      },
    );
    await t.test(
      "Registrar can work admissions but not configure policies; other roles and tenants denied",
      async () => {
        for (const role of [
          "registrar",
          "accountant",
          "reception",
          "academic_admin",
        ]) {
          const email = role + "@admission.test";
          const invite = await members(pool).inviteWorkspace(token, s, {
            email,
            assignment: { workspace: "admin", role, scopeIds: [] },
          });
          await members(pool).acceptInvitation({
            invitationToken: invite.invitationToken,
            name: role,
            password,
          });
          const actor = (await service.login({ email, password })).accessToken;
          const deviceId = randomUUID();
          const device = await service.workspaceDevice(actor, s, "admin", {
            deviceId,
            name: role,
          });
          const context = {
            workspace: "admin",
            deviceId,
            deviceToken: device.deviceToken,
          };
          if (role === "registrar") {
            assert.ok(
              (await service.admissionDirectory(actor, s, context)).records
                .length,
            );
            await assert.rejects(
              call(
                "policy",
                ids.intake,
                { version: 3, documents: [] },
                randomUUID(),
                actor,
                context,
              ),
              /FORBIDDEN/,
            );
          } else
            await assert.rejects(
              service.admissionDirectory(actor, s, context),
              /FORBIDDEN/,
            );
        }
        const other = await service.provision({
          schoolName: "Other",
          email: "other@admission.test",
          name: "Other",
          password,
        });
        const otherToken = (
          await service.login({ email: "other@admission.test", password })
        ).accessToken;
        await assert.rejects(
          service.admissionDirectory(otherToken, s, {}),
          /FORBIDDEN/,
        );
        assert.equal(
          (await service.admissionDirectory(otherToken, other.schoolId, {}))
            .records.length,
          0,
        );
      },
    );

    
  },
);

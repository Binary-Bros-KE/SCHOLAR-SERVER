import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate, loadMigrations } from "../src/database.js";
import { createService } from "../src/service.js";
import { createOfflineSigner } from "../src/offline-signer.js";
import { openLocalStore } from "../test-support/database-sqlite/src/index.js";
import { join, resolve } from "node:path";
import { createApp } from "../src/app.js";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdir, copyFile } from "node:fs/promises";
import { members } from "./member-fixture.js";

test(
  "tertiary academic structure, publication and legacy compatibility",
  { timeout: 300000 },
  async (t) => {
    const { pool, directory, cleanup } = await postgresFixture(t),
      migrations = await loadMigrations();
    await migrate(pool, migrations.slice(0, 6));
    const service = createService(pool, {
        offlineSigner: createOfflineSigner(),
      }),
      password = "Scholar Academics Test Password!";
    const school = await service.provision({
      schoolName: "Tertiary Institute",
      email: "owner@academic.test",
      name: "Owner",
      password,
    });
    const token = (
      await service.login({ email: "owner@academic.test", password })
    ).accessToken;
    const ids = Object.fromEntries(
      [
        "campus",
        "department",
        "employeeDepartment",
        "program",
        "unit1",
        "unit2",
        "curriculum",
        "year",
        "period1",
        "period2",
        "intake",
        "cohort",
        "offering",
      ].map((k) => [k, randomUUID()]),
    );
    const legacyClass = randomUUID();
    const source = async (type, id, payload) =>
      pool.query(
        "INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) VALUES($1,$2,$3,1,$4)",
        [school.schoolId, type, id, payload],
      );
    await source("academicYear", ids.year, {
      name: "2027",
      startDate: "2027-01-01",
      endDate: "2027-12-31",
      status: "open",
    });
    await source("term", ids.period1, {
      academicYearId: ids.year,
      name: "Semester 1",
      startDate: "2027-01-01",
      endDate: "2027-06-30",
      active: true,
    });
    await source("class", legacyClass, {
      academicYearId: ids.year,
      name: "Existing diploma class",
      capacity: 40,
      active: true,
    });
    const local = openLocalStore(join(directory, "legacy.sqlite"));
    cleanup.push(() => local.close());
    local.initializeSchool("Offline institution");
    const frozen = local.prepareNextChange();
    await migrate(pool);
    const command = (
      action,
      subjectId,
      input,
      operationId = randomUUID(),
      actor = token,
      context = {},
    ) =>
      service.academicCommand(actor, school.schoolId, context, {
        operationId,
        action,
        subjectId,
        input,
      });
    const create = (kind, id, payload, op) =>
      command("create", id, { kind, payload }, op);
    const catalog = async () => {
      let after = null,
        revision,
        records = [],
        first;
      do {
        const page = await service.academicCatalog(
          token,
          school.schoolId,
          {},
          after ? { after, revision } : {},
        );
        first ??= page;
        revision = page.revision;
        records.push(...page.records);
        after = page.next;
      } while (after);
      return { ...first, records };
    };
    const get = async (id) =>
      (await catalog()).records.find((r) => r.id === id);
    const update = (r, payload) =>
      command("update", r.id, { kind: r.kind, version: r.version, payload });
    await t.test(
      "upgrade retains legacy IDs and frozen local operations; calendar adoption is explicit",
      async () => {
        assert.deepEqual(local.prepareNextChange(), frozen);
        assert.equal((await catalog()).records.length, 0);
        await command("legacy.adoptYear", randomUUID(), { sourceId: ids.year });
        await command("legacy.adoptTerm", randomUUID(), {
          sourceId: ids.period1,
          ordinal: 1,
          kind: "semester",
        });
        assert.equal((await get(ids.year)).payload.name, "2027");
        assert.equal((await get(ids.period1)).payload.yearId, ids.year);
        assert.equal(
          (
            await pool.query(
              "SELECT payload FROM sync_records WHERE school_id=$1 AND entity_id=$2",
              [school.schoolId, legacyClass],
            )
          ).rows[0].payload.name,
          "Existing diploma class",
        );
        assert.deepEqual(local.prepareNextChange(), frozen);
      },
    );
    await pool.query(
      "INSERT INTO employee_departments(id,school_id,name) VALUES($1,$2,$3)",
      [ids.employeeDepartment, school.schoolId, "Computing staff"],
    );
    await create("campus", ids.campus, {
      code: "MAIN",
      name: "Main campus",
      status: "active",
    });
    await create("department", ids.department, {
      code: "ICT",
      name: "Computing",
      employeeDepartmentId: ids.employeeDepartment,
      status: "active",
    });
    const program = {
      code: "DIT",
      name: "Diploma in IT",
      departmentId: ids.department,
      awardType: "diploma",
      mode: "full_time",
      status: "draft",
    };
    await create("program", ids.program, program);
    for (const [key, code] of [
      ["unit1", "ICT101"],
      ["unit2", "ICT201"],
    ])
      await create("unit", ids[key], {
        code,
        name: code === "ICT101" ? "Computing foundations" : "Applied computing",
        departmentId: ids.department,
        contactHours: 45,
        status: "active",
      });
    const curriculum = {
      programId: ids.program,
      versionNumber: 1,
      name: "Diploma 2027",
      semesterCount: 2,
      units: [
        {
          unitId: ids.unit1,
          semester: 1,
          creditHundredths: 300,
          requirement: "required",
          electiveGroup: null,
          prerequisiteIds: [],
        },
        {
          unitId: ids.unit2,
          semester: 2,
          creditHundredths: 450,
          requirement: "required",
          electiveGroup: null,
          prerequisiteIds: [ids.unit1],
        },
      ],
      status: "draft",
    };
    await t.test(
      "publication locks contents, version clones are independent, and prerequisites are validated",
      async () => {
        await assert.rejects(
          update(await get(ids.program), { ...program, status: "active" }),
          /PUBLISH_CURRICULUM_FIRST/,
        );
        await create("curriculum", ids.curriculum, curriculum);
        await update(await get(ids.curriculum), {
          ...curriculum,
          status: "published",
        });
        await assert.rejects(
          update(await get(ids.curriculum), {
            ...curriculum,
            status: "published",
            name: "Rewrite history",
          }),
          /IMMUTABLE/,
        );
        await update(await get(ids.curriculum), {
          ...(await get(ids.curriculum)).payload,
          status: "published",
        });
        await update(await get(ids.program), { ...program, status: "active" });
        await create("curriculum", randomUUID(), {
          ...curriculum,
          versionNumber: 2,
          name: "Draft next version",
        });
        const invalid = structuredClone(curriculum);
        invalid.versionNumber = 3;
        invalid.units[1].prerequisiteIds = [ids.unit2];
        await assert.rejects(
          create("curriculum", randomUUID(), invalid),
          /PREREQUISITE/,
        );
        await assert.rejects(
          create("program", randomUUID(), { ...program, code: "dit" }),
          (e) => e.code === "23505",
        );
      },
    );
    let period = await get(ids.period1);
    await update(period, { ...period.payload, status: "open" });
    await create("period", ids.period2, {
      ...period.payload,
      name: "Semester 2",
      ordinal: 2,
      startDate: "2027-07-01",
      endDate: "2027-12-31",
      registrationStart: null,
      registrationEnd: null,
      teachingStart: null,
      teachingEnd: null,
      examStart: null,
      examEnd: null,
      status: "planned",
    });
    await create("intake", ids.intake, {
      code: "JAN27",
      name: "January 2027 diploma intake",
      programId: ids.program,
      curriculumId: ids.curriculum,
      entryPeriodId: ids.period1,
      campusId: ids.campus,
      startDate: "2027-01-15",
      admissionsOpen: "2026-10-01",
      admissionsClose: "2027-01-15",
      status: "open",
    });
    await create("cohort", ids.cohort, {
      code: "DIT27A",
      name: "Diploma 2027 group A",
      intakeId: ids.intake,
      capacity: 40,
      status: "active",
    });
    await command("legacy.mapClass", randomUUID(), {
      sourceId: legacyClass,
      cohortId: ids.cohort,
    });
    await t.test(
      "shared units support offerings across certificate/diploma curricula with protected dates and references",
      async () => {
        const certificate = randomUUID(),
          version = randomUUID();
        await create("program", certificate, {
          ...program,
          code: "CIT",
          name: "Certificate in IT",
          awardType: "certificate",
        });
        await create("curriculum", version, {
          ...curriculum,
          programId: certificate,
          name: "Certificate curriculum",
          status: "published",
        });
        await update(await get(certificate), {
          ...(await get(certificate)).payload,
          status: "active",
        });
        const offering = {
          unitId: ids.unit1,
          periodId: ids.period1,
          campusId: ids.campus,
          section: "A",
          mode: "in_person",
          capacity: 40,
          curriculumIds: [ids.curriculum, version],
          status: "open",
        };
        await create("offering", ids.offering, offering);
        assert.equal((await get(ids.offering)).payload.curriculumIds.length, 2);
        await assert.rejects(
          create("offering", randomUUID(), {
            ...offering,
            section: "B",
            capacity: 0,
          }),
          /NUMBER/,
        );
        const year = await get(ids.year);
        await assert.rejects(
          update(year, { ...year.payload, status: "closed" }),
          /CLOSED/,
        );
        await assert.rejects(
          create("period", randomUUID(), {
            ...(await get(ids.period1)).payload,
            ordinal: 3,
          }),
          /OVERLAP/,
        );
        const campus = await get(ids.campus);
        await assert.rejects(
          update(campus, { ...campus.payload, status: "archived" }),
          /ARCHIVED/,
        );
      },
    );
    await t.test(
      "stale edits, lost response retries, catalog revisions, tenant isolation and rollback",
      async () => {
        const record = await get(ids.department),
          op = randomUUID(),
          input = {
            kind: "department",
            version: record.version,
            payload: { ...record.payload, name: "Computing department" },
          };
        const result = await command("update", record.id, input, op);
        assert.deepEqual(await command("update", record.id, input, op), result);
        await assert.rejects(
          command(
            "update",
            record.id,
            { ...input, payload: { ...input.payload, name: "Stale" } },
            randomUUID(),
          ),
          /STALE/,
        );
        const oldRevision = (await catalog()).revision;
        await create("campus", randomUUID(), {
          code: "WEST",
          name: "West campus",
          status: "active",
        });
        await assert.rejects(
          service.academicCatalog(
            token,
            school.schoolId,
            {},
            { revision: oldRevision },
          ),
          /CATALOG_CHANGED/,
        );
        // A student workspace must name exactly one current student.
        const m = members(pool),
          student = await m.acceptInvitation({
            ...(await m.invite(null, school.schoolId, {
              email: "student@academic.test",
              role: "staff",
            })),
            name: "Student",
            password,
          });
        const invited = await service
          .assignWorkspace(token, school.schoolId, student.userId, {
            workspace: "student",
            role: "student",
            scopeIds: [],
          })
          .catch((e) => e);
        assert.equal(invited.code, "INVALID_STUDENT_LINK");
        const other = await service.provision({
            schoolName: "Other Institute",
            email: "other@academic.test",
            name: "Other",
            password,
          }),
          otherToken = (
            await service.login({ email: "other@academic.test", password })
          ).accessToken;
        await assert.rejects(
          service.academicCatalog(otherToken, school.schoolId, {}),
          /FORBIDDEN/,
        );
        const absent = randomUUID(),
          revision = (await catalog()).revision;
        await pool.query(
          "CREATE FUNCTION fail_academic_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event='academics.create' THEN RAISE EXCEPTION 'test failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_academic_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_academic_audit()",
        );
        await assert.rejects(
          create("campus", absent, {
            code: "ROLLBACK",
            name: "Not committed",
            status: "active",
          }),
        );
        await pool.query(
          "DROP TRIGGER fail_academic_audit ON audit_events; DROP FUNCTION fail_academic_audit()",
        );
        assert.equal(await get(absent), undefined);
        assert.equal((await catalog()).revision, revision);
      },
    );
    
  },
);

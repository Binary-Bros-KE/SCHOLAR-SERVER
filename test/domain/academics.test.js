import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  normalizeAcademic as normalize,
  validateAcademicChange as change,
  validateAcademicCatalog as validate,
} from "../../src/domain/academics.js";

function catalog() {
  const ids = Object.fromEntries(
      [
        "campus",
        "department",
        "program",
        "unit1",
        "unit2",
        "curriculum",
        "year",
        "period",
        "intake",
        "cohort",
        "offering",
      ].map((k) => [k, randomUUID()]),
    ),
    rows = [];
  const add = (kind, id, payload) =>
    rows.push({ id, kind, payload: normalize(kind, payload) });
  add("campus", ids.campus, {
    code: "MAIN",
    name: "Main campus",
    status: "active",
  });
  add("department", ids.department, {
    code: "ICT",
    name: "Computing",
    employeeDepartmentId: null,
    status: "active",
  });
  add("program", ids.program, {
    code: "DIT",
    name: "Diploma in IT",
    departmentId: ids.department,
    awardType: "diploma",
    mode: "full_time",
    status: "active",
  });
  for (const [key, code] of [
    ["unit1", "ICT101"],
    ["unit2", "ICT201"],
  ])
    add("unit", ids[key], {
      code,
      name: code,
      departmentId: ids.department,
      contactHours: 40,
      status: "active",
    });
  const units = [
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
  ];
  add("curriculum", ids.curriculum, {
    programId: ids.program,
    versionNumber: 1,
    name: "2027 curriculum",
    semesterCount: 2,
    units,
    status: "published",
  });
  add("year", ids.year, {
    name: "2027",
    startDate: "2027-01-01",
    endDate: "2027-12-31",
    status: "open",
  });
  add("period", ids.period, {
    yearId: ids.year,
    name: "Semester 1",
    kind: "semester",
    ordinal: 1,
    startDate: "2027-01-01",
    endDate: "2027-06-30",
    registrationStart: "2026-12-01",
    registrationEnd: "2027-01-15",
    teachingStart: "2027-01-15",
    teachingEnd: "2027-05-31",
    examStart: "2027-06-01",
    examEnd: "2027-06-15",
    status: "open",
  });
  add("intake", ids.intake, {
    code: "JAN27",
    name: "January 2027",
    programId: ids.program,
    curriculumId: ids.curriculum,
    entryPeriodId: ids.period,
    campusId: ids.campus,
    startDate: "2027-01-15",
    admissionsOpen: null,
    admissionsClose: null,
    status: "open",
  });
  add("cohort", ids.cohort, {
    code: "DIT27A",
    name: "DIT January group A",
    intakeId: ids.intake,
    capacity: 40,
    status: "active",
  });
  add("offering", ids.offering, {
    unitId: ids.unit1,
    periodId: ids.period,
    campusId: ids.campus,
    section: "A",
    mode: "in_person",
    capacity: 40,
    curriculumIds: [ids.curriculum],
    status: "open",
  });
  return { ids, rows, of: (kind) => rows.find((r) => r.kind === kind) };
}
test("certificate/diploma catalog validates semesters, prerequisites and immutable published content", () => {
  const { rows, of } = catalog();
  validate(rows);
  const c = of("curriculum");
  // JSONB object property order never affects identity comparison.
  change(
    "curriculum",
    c.id,
    normalize("curriculum", c.payload),
    {
      ...c.payload,
      units: c.payload.units.map((u) =>
        Object.fromEntries(Object.entries(u).reverse()),
      ),
    },
    rows,
    {},
  );
  assert.throws(
    () =>
      change(
        "curriculum",
        c.id,
        { ...c.payload, name: "Rewritten" },
        c.payload,
        rows,
        {},
      ),
    /IMMUTABLE/,
  );
  const p = structuredClone(c.payload);
  p.units[0].semester = 31;
  assert.throws(() => normalize("curriculum", p), /NUMBER|SEMESTER/);
  const broken = structuredClone(c.payload);
  for (const u of broken.units) u.semester = 1;
  assert.throws(() => normalize("curriculum", broken), /PREREQUISITE/);
  assert.throws(
    () =>
      change(
        "unit",
        of("unit").id,
        { ...of("unit").payload, name: "Renamed historical unit" },
        of("unit").payload,
        rows,
        {},
      ),
    /IMMUTABLE/,
  );
});
test("cross-record dates, archive rules and published intake references protect the whole graph", () => {
  const { rows, of } = catalog();
  const period = of("period");
  assert.throws(
    () =>
      change(
        "period",
        period.id,
        { ...period.payload, endDate: "2028-01-01" },
        period.payload,
        rows,
        {},
      ),
    /OUTSIDE_YEAR/,
  );
  assert.throws(
    () =>
      change(
        "year",
        of("year").id,
        { ...of("year").payload, status: "closed" },
        of("year").payload,
        rows,
        {},
      ),
    /YEAR_CLOSED|PERIOD_CLOSED/,
  );
  assert.throws(
    () =>
      change(
        "unit",
        of("unit").id,
        { ...of("unit").payload, status: "archived" },
        of("unit").payload,
        rows,
        {},
      ),
    /ARCHIVED_REFERENCE/,
  );
  const duplicate = {
    ...period,
    id: randomUUID(),
    payload: { ...period.payload, ordinal: 2 },
  };
  assert.throws(() => validate([...rows, duplicate]), /PERIOD_OVERLAP/);
  const curriculum = of("curriculum");
  assert.throws(
    () =>
      change(
        "curriculum",
        curriculum.id,
        { ...curriculum.payload, status: "draft" },
        curriculum.payload,
        rows,
        {},
      ),
    /UNPUBLISH/,
  );
});
test("closing an intake stops admissions without archiving its continuing cohort", () => {
  const { rows, of } = catalog();
  const intake = of("intake");
  assert.doesNotThrow(() =>
    change(
      "intake",
      intake.id,
      { ...intake.payload, status: "closed" },
      intake.payload,
      rows,
      {},
    ),
  );
  assert.equal(of("cohort").payload.status, "active");
});

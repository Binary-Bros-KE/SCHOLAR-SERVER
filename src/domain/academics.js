export const ACADEMIC_KINDS = [
  "campus",
  "department",
  "program",
  "unit",
  "curriculum",
  "year",
  "period",
  "intake",
  "cohort",
  "offering",
  "legacyMap",
];
const deny = (code) => {
  throw Object.assign(new Error(code), { code });
};
const text = (x, max = 100) => {
  if (typeof x !== "string" || !x.trim() || x.trim().length > max)
    deny("ACADEMIC_INVALID_TEXT");
  return x.trim().normalize("NFKC");
};
const code = (x) => {
  const value = text(x, 40).toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9._/-]*$/.test(value)) deny("ACADEMIC_INVALID_CODE");
  return value;
};
const id = (x) => {
  if (
    typeof x !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      x,
    )
  )
    deny("ACADEMIC_INVALID_REFERENCE");
  return x;
};
const optional = (x, parse) => (x === null ? null : parse(x));
const integer = (x, min = 1, max = 10000) => {
  if (!Number.isSafeInteger(x) || x < min || x > max)
    deny("ACADEMIC_INVALID_NUMBER");
  return x;
};
const choice = (x, values) => {
  if (!values.includes(x)) deny("ACADEMIC_INVALID_STATE");
  return x;
};
const date = (x) => {
  if (
    typeof x !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(x) ||
    !Number.isFinite(Date.parse(x + "T00:00:00Z")) ||
    new Date(x + "T00:00:00Z").toISOString().slice(0, 10) !== x
  )
    deny("ACADEMIC_INVALID_DATE");
  return x;
};
function fields(x, keys) {
  if (
    !x ||
    typeof x !== "object" ||
    Array.isArray(x) ||
    Object.keys(x).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(x, k))
  )
    deny("ACADEMIC_INVALID_FIELDS");
}
function ids(x) {
  if (!Array.isArray(x) || x.length > 100 || new Set(x).size !== x.length)
    deny("ACADEMIC_INVALID_REFERENCE");
  return x.map(id).sort();
}
const range = (start, end) => {
  if (start > end) deny("ACADEMIC_INVALID_DATE_RANGE");
};
const states = ["active", "archived"];
export const canonicalAcademic = (x) =>
  Array.isArray(x)
    ? x.map(canonicalAcademic)
    : x && typeof x === "object"
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, canonicalAcademic(x[k])]),
        )
      : x;
export function normalizeAcademic(kind, p) {
  switch (kind) {
    case "campus":
      fields(p, ["code", "name", "status"]);
      return {
        code: code(p.code),
        name: text(p.name),
        status: choice(p.status, states),
      };
    case "department":
      fields(p, ["code", "name", "employeeDepartmentId", "status"]);
      return {
        code: code(p.code),
        name: text(p.name),
        employeeDepartmentId: optional(p.employeeDepartmentId, id),
        status: choice(p.status, states),
      };
    case "program":
      fields(p, [
        "code",
        "name",
        "departmentId",
        "awardType",
        "mode",
        "status",
      ]);
      return {
        code: code(p.code),
        name: text(p.name, 200),
        departmentId: id(p.departmentId),
        awardType: choice(p.awardType, ["certificate", "diploma"]),
        mode: choice(p.mode, ["full_time", "part_time"]),
        status: choice(p.status, ["draft", "active", "archived"]),
      };
    case "unit":
      fields(p, ["code", "name", "departmentId", "contactHours", "status"]);
      return {
        code: code(p.code),
        name: text(p.name, 200),
        departmentId: id(p.departmentId),
        contactHours: optional(p.contactHours, (x) => integer(x, 0, 10000)),
        status: choice(p.status, states),
      };
    case "curriculum": {
      fields(p, [
        "programId",
        "versionNumber",
        "name",
        "semesterCount",
        "units",
        "status",
      ]);
      if (!Array.isArray(p.units) || p.units.length > 200)
        deny("ACADEMIC_INVALID_CURRICULUM");
      const units = p.units
        .map((u) => {
          fields(u, [
            "unitId",
            "semester",
            "creditHundredths",
            "requirement",
            "electiveGroup",
            "prerequisiteIds",
          ]);
          return {
            unitId: id(u.unitId),
            semester: integer(u.semester, 1, 30),
            creditHundredths: optional(u.creditHundredths, (x) =>
              integer(x, 0, 100000),
            ),
            requirement: choice(u.requirement, ["required", "elective"]),
            electiveGroup: optional(u.electiveGroup, (x) => text(x, 60)),
            prerequisiteIds: ids(u.prerequisiteIds),
          };
        })
        .sort((a, b) => a.unitId.localeCompare(b.unitId));
      if (new Set(units.map((u) => u.unitId)).size !== units.length)
        deny("ACADEMIC_DUPLICATE_UNIT");
      const value = {
        programId: id(p.programId),
        versionNumber: integer(p.versionNumber, 1, 999),
        name: text(p.name),
        semesterCount: integer(p.semesterCount, 1, 30),
        units,
        status: choice(p.status, ["draft", "published", "archived"]),
      };
      for (const u of units) {
        if (u.semester > value.semesterCount) deny("ACADEMIC_INVALID_SEMESTER");
        if (
          (u.requirement === "required" && u.electiveGroup) ||
          (u.requirement === "elective" && !u.electiveGroup)
        )
          deny("ACADEMIC_ELECTIVE_GROUP_REQUIRED");
        for (const ref of u.prerequisiteIds) {
          const before = units.find((x) => x.unitId === ref);
          if (!before || before.semester >= u.semester)
            deny("ACADEMIC_INVALID_PREREQUISITE");
        }
      }
      return value;
    }
    case "year": {
      fields(p, ["name", "startDate", "endDate", "status"]);
      const value = {
        name: text(p.name),
        startDate: date(p.startDate),
        endDate: date(p.endDate),
        status: choice(p.status, ["open", "closed"]),
      };
      range(value.startDate, value.endDate);
      return value;
    }
    case "period": {
      fields(p, [
        "yearId",
        "name",
        "kind",
        "ordinal",
        "startDate",
        "endDate",
        "registrationStart",
        "registrationEnd",
        "teachingStart",
        "teachingEnd",
        "examStart",
        "examEnd",
        "status",
      ]);
      const value = {
        yearId: id(p.yearId),
        name: text(p.name),
        kind: choice(p.kind, ["semester", "trimester", "term"]),
        ordinal: integer(p.ordinal, 1, 30),
        startDate: date(p.startDate),
        endDate: date(p.endDate),
        registrationStart: optional(p.registrationStart, date),
        registrationEnd: optional(p.registrationEnd, date),
        teachingStart: optional(p.teachingStart, date),
        teachingEnd: optional(p.teachingEnd, date),
        examStart: optional(p.examStart, date),
        examEnd: optional(p.examEnd, date),
        status: choice(p.status, ["planned", "open", "closed"]),
      };
      range(value.startDate, value.endDate);
      for (const key of ["registration", "teaching", "exam"]) {
        const start = value[key + "Start"],
          end = value[key + "End"];
        if ((start === null) !== (end === null))
          deny("ACADEMIC_WINDOW_PAIR_REQUIRED");
        if (start) {
          range(start, end);
          if (
            end > value.endDate ||
            (key !== "registration" && start < value.startDate)
          )
            deny("ACADEMIC_WINDOW_OUTSIDE_PERIOD");
        }
      }
      return value;
    }
    case "intake": {
      fields(p, [
        "code",
        "name",
        "programId",
        "curriculumId",
        "entryPeriodId",
        "campusId",
        "startDate",
        "admissionsOpen",
        "admissionsClose",
        "status",
      ]);
      const value = {
        code: code(p.code),
        name: text(p.name),
        programId: id(p.programId),
        curriculumId: id(p.curriculumId),
        entryPeriodId: id(p.entryPeriodId),
        campusId: id(p.campusId),
        startDate: date(p.startDate),
        admissionsOpen: optional(p.admissionsOpen, date),
        admissionsClose: optional(p.admissionsClose, date),
        status: choice(p.status, ["planned", "open", "closed"]),
      };
      if ((value.admissionsOpen === null) !== (value.admissionsClose === null))
        deny("ACADEMIC_WINDOW_PAIR_REQUIRED");
      if (value.admissionsOpen)
        range(value.admissionsOpen, value.admissionsClose);
      return value;
    }
    case "cohort":
      fields(p, ["code", "name", "intakeId", "capacity", "status"]);
      return {
        code: code(p.code),
        name: text(p.name),
        intakeId: id(p.intakeId),
        capacity: optional(p.capacity, (x) => integer(x)),
        status: choice(p.status, states),
      };
    case "offering":
      fields(p, [
        "unitId",
        "periodId",
        "campusId",
        "section",
        "mode",
        "capacity",
        "curriculumIds",
        "status",
      ]);
      return {
        unitId: id(p.unitId),
        periodId: id(p.periodId),
        campusId: id(p.campusId),
        section: code(p.section),
        mode: choice(p.mode, ["in_person", "online", "blended"]),
        capacity: optional(p.capacity, (x) => integer(x)),
        curriculumIds: ids(p.curriculumIds),
        status: choice(p.status, ["planned", "open", "closed", "cancelled"]),
      };
    case "legacyMap":
      fields(p, [
        "sourceType",
        "sourceId",
        "sourceVersion",
        "targetType",
        "targetId",
      ]);
      return {
        sourceType: choice(p.sourceType, ["academicYear", "term", "class"]),
        sourceId: id(p.sourceId),
        sourceVersion: integer(p.sourceVersion, 1, 2147483647),
        targetType: choice(p.targetType, ["year", "period", "cohort"]),
        targetId: id(p.targetId),
      };
    default:
      deny("ACADEMIC_UNKNOWN_KIND");
  }
}
export function academicKey(kind, p) {
  if (["campus", "department", "program", "unit"].includes(kind))
    return p.code.toLowerCase();
  if (kind === "curriculum") return `${p.programId}/${p.versionNumber}`;
  if (kind === "year") return p.name.toLowerCase();
  if (kind === "period") return `${p.yearId}/${p.ordinal}`;
  if (kind === "intake") return `${p.programId}/${p.code.toLowerCase()}`;
  if (kind === "cohort") return p.code.toLowerCase();
  if (kind === "offering")
    return `${p.unitId}/${p.periodId}/${p.campusId}/${p.section.toLowerCase()}`;
  return `${p.sourceType}/${p.sourceId}`;
}
export function validateAcademicCatalog(
  records,
  { employeeDepartments = [], legacy = [] } = {},
) {
  const of = (kind) => records.filter((r) => r.kind === kind),
    find = (kind, ref) => {
      const r = records.find((r) => r.kind === kind && r.id === ref);
      if (!r) deny("ACADEMIC_MISSING_REFERENCE");
      return r.payload;
    };
  const active = (kind, ref) => {
    const p = find(kind, ref);
    if (p.status === "archived") deny("ACADEMIC_ARCHIVED_REFERENCE");
    return p;
  };
  for (const r of records) {
    const p = r.payload;
    if (
      r.kind === "department" &&
      p.employeeDepartmentId &&
      !employeeDepartments.some((d) => d.id === p.employeeDepartmentId)
    )
      deny("ACADEMIC_EMPLOYEE_DEPARTMENT_NOT_FOUND");
    if (r.kind === "program") {
      (p.status === "archived" ? find : active)("department", p.departmentId);
      if (
        p.status === "active" &&
        !of("curriculum").some(
          (c) =>
            c.payload.programId === r.id && c.payload.status === "published",
        )
      )
        deny("ACADEMIC_PUBLISH_CURRICULUM_FIRST");
    }
    if (r.kind === "unit")
      (p.status === "archived" ? find : active)("department", p.departmentId);
    if (r.kind === "curriculum") {
      find("program", p.programId);
      for (const u of p.units) {
        find("unit", u.unitId);
      }
      if (p.status === "published" && !p.units.length)
        deny("ACADEMIC_CURRICULUM_EMPTY");
    }
    if (r.kind === "period") {
      const y = find("year", p.yearId);
      if (p.startDate < y.startDate || p.endDate > y.endDate)
        deny("ACADEMIC_PERIOD_OUTSIDE_YEAR");
      if (p.status === "open" && y.status !== "open")
        deny("ACADEMIC_YEAR_CLOSED");
      if (
        of("period").some(
          (x) =>
            x.id !== r.id &&
            x.payload.yearId === p.yearId &&
            x.payload.startDate <= p.endDate &&
            p.startDate <= x.payload.endDate,
        )
      )
        deny("ACADEMIC_PERIOD_OVERLAP");
    }
    if (r.kind === "intake") {
      const program = find("program", p.programId),
        curriculum = find("curriculum", p.curriculumId),
        period = find("period", p.entryPeriodId);
      find("campus", p.campusId);
      if (curriculum.programId !== p.programId)
        deny("ACADEMIC_CURRICULUM_PROGRAM_MISMATCH");
      if (p.startDate < period.startDate || p.startDate > period.endDate)
        deny("ACADEMIC_INTAKE_OUTSIDE_PERIOD");
      if (p.status !== "closed") {
        active("campus", p.campusId);
        for (const u of curriculum.units) active("unit", u.unitId);
        if (program.status !== "active" || curriculum.status !== "published")
          deny("ACADEMIC_INTAKE_REQUIRES_PUBLISHED_PROGRAM");
      }
      if (
        p.status === "open" &&
        (period.status === "closed" ||
          find("year", period.yearId).status !== "open")
      )
        deny("ACADEMIC_PERIOD_CLOSED");
    }
    if (r.kind === "cohort") {
      // Closing admissions must not end an existing cohort's multi-period studies.
      find("intake", p.intakeId);
    }
    if (r.kind === "offering") {
      find("unit", p.unitId);
      const period = find("period", p.periodId);
      find("campus", p.campusId);
      if (!p.curriculumIds.length)
        deny("ACADEMIC_OFFERING_CURRICULUM_REQUIRED");
      for (const ref of p.curriculumIds) {
        const c = find("curriculum", ref);
        if (!c.units.some((u) => u.unitId === p.unitId))
          deny("ACADEMIC_UNIT_NOT_IN_CURRICULUM");
        if (
          ["planned", "open"].includes(p.status) &&
          (c.status !== "published" ||
            find("program", c.programId).status !== "active")
        )
          deny("ACADEMIC_OFFERING_REQUIRES_PUBLISHED_CURRICULUM");
      }
      if (["planned", "open"].includes(p.status)) {
        active("unit", p.unitId);
        active("campus", p.campusId);
        if (
          period.status === "closed" ||
          find("year", period.yearId).status !== "open"
        )
          deny("ACADEMIC_PERIOD_CLOSED");
      }
      if (p.status === "open" && period.status !== "open")
        deny("ACADEMIC_OPEN_PERIOD_FIRST");
    }
    if (r.kind === "legacyMap") {
      const source = legacy.find(
        (x) =>
          x.entityType === p.sourceType &&
          x.entityId === p.sourceId &&
          !x.deleted,
      );
      if (!source) deny("ACADEMIC_LEGACY_SOURCE_NOT_FOUND");
      const target = find(p.targetType, p.targetId);
      if (
        !(
          { academicYear: "year", term: "period", class: "cohort" }[
            p.sourceType
          ] === p.targetType
        )
      )
        deny("ACADEMIC_INVALID_MAPPING");
      if (p.sourceType !== "class" && p.sourceId !== p.targetId)
        deny("ACADEMIC_LEGACY_ID_MUST_BE_PRESERVED");
      if (
        p.sourceType === "class" &&
        find("period", find("intake", target.intakeId).entryPeriodId).yearId !==
          source.payload.academicYearId
      )
        deny("ACADEMIC_LEGACY_YEAR_MISMATCH");
    }
  }
}
export function validateAcademicChange(kind, id, p, old, records, context) {
  if (old) {
    const same = (a, b) =>
      JSON.stringify(canonicalAcademic(a)) ===
      JSON.stringify(canonicalAcademic(b));
    if (
      kind === "curriculum" &&
      old.status !== "draft" &&
      !same({ ...p, status: old.status }, old)
    )
      deny("ACADEMIC_PUBLISHED_CURRICULUM_IMMUTABLE");
    if (kind === "curriculum" && old.status !== "draft" && p.status === "draft")
      deny("ACADEMIC_CANNOT_UNPUBLISH");
    if (
      kind === "unit" &&
      records.some(
        (r) =>
          r.kind === "curriculum" &&
          r.payload.status !== "draft" &&
          r.payload.units.some((u) => u.unitId === id),
      ) &&
      !same({ ...p, status: old.status }, old)
    )
      deny("ACADEMIC_PUBLISHED_UNIT_IMMUTABLE");
    if (
      kind === "program" &&
      records.some(
        (r) =>
          r.kind === "curriculum" &&
          r.payload.programId === id &&
          r.payload.status !== "draft",
      ) &&
      ["code", "awardType", "mode"].some((k) => old[k] !== p[k])
    )
      deny("ACADEMIC_PUBLISHED_PROGRAM_IMMUTABLE");
    if (
      kind === "intake" &&
      ["programId", "curriculumId", "entryPeriodId", "campusId"].some(
        (k) => old[k] !== p[k],
      ) &&
      records.some((r) => r.kind === "cohort" && r.payload.intakeId === id)
    )
      deny("ACADEMIC_INTAKE_ALREADY_HAS_COHORTS");
    if (kind === "legacyMap") deny("ACADEMIC_MAPPING_IMMUTABLE");
    if (
      kind === "cohort" &&
      p.intakeId !== old.intakeId &&
      records.some(
        (r) =>
          r.kind === "legacyMap" &&
          r.payload.targetType === "cohort" &&
          r.payload.targetId === id,
      )
    )
      deny("ACADEMIC_MAPPED_COHORT_IMMUTABLE");
  }
  if (
    kind === "curriculum" &&
    p.status === "published" &&
    old?.status !== "published" &&
    records.find((r) => r.kind === "program" && r.id === p.programId)?.payload
      .status === "archived"
  )
    deny("ACADEMIC_ARCHIVED_REFERENCE");
  if (
    kind === "curriculum" &&
    p.status === "published" &&
    old?.status !== "published"
  )
    for (const u of p.units)
      if (
        records.find((r) => r.kind === "unit" && r.id === u.unitId)?.payload
          .status !== "active"
      )
        deny("ACADEMIC_ARCHIVED_REFERENCE");
  validateAcademicCatalog(
    records.filter((r) => r.id !== id).concat({ id, kind, payload: p }),
    context,
  );
}

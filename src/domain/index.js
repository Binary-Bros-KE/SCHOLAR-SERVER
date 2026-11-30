import { createHash } from "node:crypto";
export const DOMAIN_TYPES = [
  "academicYear",
  "term",
  "class",
  "student",
  "guardian",
  "studentGuardian",
  "enrollment",
  "attendanceSettings",
  "attendance",
];
export const ALL_ENTITY_TYPES = ["school", "note", ...DOMAIN_TYPES];
export const OFFLINE_GRANT_MS = 72 * 60 * 60 * 1000;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export class DomainError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const fail = (code) => {
  throw new DomainError(code);
};
function text(value, max = 100) {
  if (typeof value !== "string") fail("INVALID_TEXT");
  const normalized = value.trim().normalize("NFKC");
  if (!normalized || normalized.length > max) fail("INVALID_TEXT");
  return normalized;
}
function id(value) {
  if (typeof value !== "string" || !UUID.test(value))
    fail("INVALID_REFERENCE_ID");
  return value;
}
function bool(value) {
  if (typeof value !== "boolean") fail("INVALID_BOOLEAN");
  return value;
}
function oneOf(value, values) {
  if (!values.includes(value)) fail("INVALID_STATUS");
  return value;
}
function date(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) ||
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value
  )
    fail("INVALID_DATE");
  return value;
}
function fields(input, keys) {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).length !== keys.length ||
    keys.some((key) => !Object.hasOwn(input, key))
  )
    fail("INVALID_FIELDS");
}
function range(start, end) {
  if (start > end) fail("INVALID_DATE_RANGE");
}
function optional(value, parser) {
  return value === null ? null : parser(value);
}

export function attendanceId(studentId, day) {
  const hex = createHash("sha256")
    .update(`scholar-attendance-v1\0${studentId}\0${day}`)
    .digest("hex")
    .slice(0, 32)
    .split("");
  hex[12] = "8";
  hex[16] = ((parseInt(hex[16], 16) & 3) | 8).toString(16);
  const value = hex.join("");
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}
export function schoolDate(now = Date.now(), timeZone = "Africa/Nairobi") {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type) => parts.find((p) => p.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}
export function classOnDate(enrollment, day) {
  if (
    day < enrollment.enrolledOn ||
    (enrollment.endedOn && day > enrollment.endedOn)
  )
    return null;
  return (
    enrollment.placements?.find((p) => p.from <= day && (!p.to || p.to >= day))
      ?.classId ?? null
  );
}
function placements(input, enrollment) {
  if (!Array.isArray(input) || !input.length || input.length > 100)
    fail("INVALID_PLACEMENT_HISTORY");
  const result = input.map((item) => {
    fields(item, ["classId", "from", "to"]);
    const segment = {
      classId: id(item.classId),
      from: date(item.from),
      to: optional(item.to, date),
    };
    if (segment.to) range(segment.from, segment.to);
    return segment;
  });
  for (let i = 0; i < result.length; i++) {
    if (
      i &&
      (!result[i - 1].to ||
        new Date(Date.parse(`${result[i - 1].to}T00:00:00Z`) + 86_400_000)
          .toISOString()
          .slice(0, 10) !== result[i].from)
    )
      fail("INVALID_PLACEMENT_HISTORY");
  }
  if (
    result[0].from < enrollment.enrolledOn ||
    result.at(-1).classId !== enrollment.classId ||
    result.at(-1).to !== enrollment.endedOn
  )
    fail("INVALID_PLACEMENT_HISTORY");
  return result;
}

/** Canonical payloads keep local rules, wire hashes, and server validation aligned. */
export function normalizePayload(type, input) {
  let value;
  switch (type) {
    case "academicYear":
      fields(input, ["name", "startDate", "endDate", "status"]);
      value = {
        name: text(input.name),
        startDate: date(input.startDate),
        endDate: date(input.endDate),
        status: oneOf(input.status, ["open", "closed"]),
      };
      range(value.startDate, value.endDate);
      return value;
    case "term":
      fields(input, [
        "academicYearId",
        "name",
        "startDate",
        "endDate",
        "active",
      ]);
      value = {
        academicYearId: id(input.academicYearId),
        name: text(input.name),
        startDate: date(input.startDate),
        endDate: date(input.endDate),
        active: bool(input.active),
      };
      range(value.startDate, value.endDate);
      return value;
    case "class":
      fields(input, ["academicYearId", "name", "capacity", "active"]);
      if (
        input.capacity !== null &&
        (!Number.isInteger(input.capacity) ||
          input.capacity < 1 ||
          input.capacity > 10000)
      )
        fail("INVALID_CAPACITY");
      return {
        academicYearId: id(input.academicYearId),
        name: text(input.name),
        capacity: input.capacity,
        active: bool(input.active),
      };
    case "student": {
      fields(input, [
        "admissionNumber",
        "firstName",
        "lastName",
        "birthDate",
        "active",
      ]);
      const admissionNumber = text(input.admissionNumber, 40).toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9/._-]{0,39}$/.test(admissionNumber))
        fail("INVALID_ADMISSION_NUMBER");
      return {
        admissionNumber,
        firstName: text(input.firstName),
        lastName: text(input.lastName),
        birthDate: optional(input.birthDate, date),
        active: bool(input.active),
      };
    }
    case "guardian": {
      fields(input, ["name", "phone", "email", "active"]);
      const phone = optional(input.phone, (v) => text(v, 40));
      const email = optional(input.email, (v) => text(v, 254).toLowerCase());
      if (!phone && !email) fail("GUARDIAN_CONTACT_REQUIRED");
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        fail("INVALID_EMAIL");
      return {
        name: text(input.name, 200),
        phone,
        email,
        active: bool(input.active),
      };
    }
    case "studentGuardian":
      fields(input, ["studentId", "guardianId", "relationship", "active"]);
      return {
        studentId: id(input.studentId),
        guardianId: id(input.guardianId),
        relationship: text(input.relationship, 60),
        active: bool(input.active),
      };
    case "enrollment":
      fields(input, [
        "studentId",
        "classId",
        "academicYearId",
        "status",
        "enrolledOn",
        "endedOn",
        ...(Object.hasOwn(input ?? {}, "placements") ? ["placements"] : []),
      ]);
      value = {
        studentId: id(input.studentId),
        classId: id(input.classId),
        academicYearId: id(input.academicYearId),
        status: oneOf(input.status, ["active", "withdrawn", "completed"]),
        enrolledOn: date(input.enrolledOn),
        endedOn: optional(input.endedOn, date),
      };
      if ((value.status === "active") !== (value.endedOn === null))
        fail("INVALID_ENROLLMENT_END");
      if (value.endedOn !== null) range(value.enrolledOn, value.endedOn);
      if (Object.hasOwn(input, "placements"))
        value.placements = placements(input.placements, value);
      return value;
    case "attendanceSettings":
      fields(input, ["timeZone"]);
      try {
        new Intl.DateTimeFormat("en", { timeZone: input.timeZone }).format();
      } catch {
        fail("INVALID_TIME_ZONE");
      }
      return { timeZone: text(input.timeZone, 100) };
    case "attendance":
      fields(input, [
        "studentId",
        "enrollmentId",
        "academicYearId",
        "classId",
        "settingsId",
        "date",
        "status",
        "note",
        "voided",
      ]);
      return {
        studentId: id(input.studentId),
        enrollmentId: id(input.enrollmentId),
        academicYearId: id(input.academicYearId),
        classId: id(input.classId),
        settingsId: id(input.settingsId),
        date: date(input.date),
        status: oneOf(input.status, ["present", "absent", "late", "excused"]),
        note: optional(input.note, (v) => text(v, 500)),
        voided: bool(input.voided),
      };
    default:
      fail("UNKNOWN_ENTITY_TYPE");
  }
}

export function canWrite(role, type) {
  if (
    ["school", "academicYear", "term", "class", "attendanceSettings"].includes(
      type,
    )
  )
    return ["owner", "admin"].includes(role);
  return ["owner", "admin", "staff"].includes(role);
}

/** records are same-school active or archived records; deleted snapshots are excluded. */
export function validateDomainChange(
  type,
  entityId,
  payload,
  records,
  previous = null,
) {
  const peers = (kind) =>
    records.filter(
      (r) =>
        r.entityType === kind && !(kind === type && r.entityId === entityId),
    );
  const find = (kind, reference) =>
    records.find((r) => r.entityType === kind && r.entityId === reference)
      ?.payload;
  const requireReference = (kind, reference) =>
    find(kind, reference) ?? fail("REFERENCE_NOT_FOUND");
  const activeEnrollments = peers("enrollment").filter(
    (r) => r.payload.status === "active",
  );
  const nameKey = (name) => name.normalize("NFKC").toLowerCase();
  const immutable = (keys) => {
    if (previous && keys.some((key) => previous[key] !== payload[key]))
      fail("IMMUTABLE_REFERENCE");
  };
  const year = () => requireReference("academicYear", payload.academicYearId);
  switch (type) {
    case "academicYear":
      if (
        peers(type).some(
          (r) => nameKey(r.payload.name) === nameKey(payload.name),
        )
      )
        fail("DUPLICATE_ACADEMIC_YEAR");
      if (
        peers("term").some(
          (r) =>
            r.payload.academicYearId === entityId &&
            (r.payload.startDate < payload.startDate ||
              r.payload.endDate > payload.endDate),
        )
      )
        fail("TERM_OUTSIDE_ACADEMIC_YEAR");
      if (
        peers("enrollment").some(
          (r) =>
            r.payload.academicYearId === entityId &&
            (r.payload.enrolledOn < payload.startDate ||
              (r.payload.endedOn ?? r.payload.enrolledOn) > payload.endDate),
        )
      )
        fail("ENROLLMENT_OUTSIDE_ACADEMIC_YEAR");
      if (
        payload.status === "closed" &&
        activeEnrollments.some((r) => r.payload.academicYearId === entityId)
      )
        fail("ACTIVE_ENROLLMENTS_EXIST");
      if (
        peers("attendance").some(
          (r) =>
            r.payload.academicYearId === entityId &&
            !r.payload.voided &&
            (r.payload.date < payload.startDate ||
              r.payload.date > payload.endDate),
        )
      )
        fail("ATTENDANCE_OUTSIDE_ACADEMIC_YEAR");
      break;
    case "term": {
      immutable(["academicYearId"]);
      const parent = year();
      if (
        payload.startDate < parent.startDate ||
        payload.endDate > parent.endDate
      )
        fail("TERM_OUTSIDE_ACADEMIC_YEAR");
      if (
        peers(type).some(
          (r) =>
            r.payload.academicYearId === payload.academicYearId &&
            nameKey(r.payload.name) === nameKey(payload.name),
        )
      )
        fail("DUPLICATE_TERM");
      if (
        payload.active &&
        peers(type).some(
          (r) =>
            r.payload.active &&
            r.payload.academicYearId === payload.academicYearId &&
            r.payload.startDate <= payload.endDate &&
            r.payload.endDate >= payload.startDate,
        )
      )
        fail("OVERLAPPING_TERMS");
      break;
    }
    case "class":
      immutable(["academicYearId"]);
      year();
      if (
        peers(type).some(
          (r) =>
            r.payload.academicYearId === payload.academicYearId &&
            nameKey(r.payload.name) === nameKey(payload.name),
        )
      )
        fail("DUPLICATE_CLASS");
      if (
        !payload.active &&
        activeEnrollments.some((r) => r.payload.classId === entityId)
      )
        fail("ACTIVE_ENROLLMENTS_EXIST");
      if (
        payload.capacity !== null &&
        activeEnrollments.filter((r) => r.payload.classId === entityId).length >
          payload.capacity
      )
        fail("CLASS_CAPACITY_EXCEEDED");
      break;
    case "student":
      if (
        peers(type).some(
          (r) => r.payload.admissionNumber === payload.admissionNumber,
        )
      )
        fail("DUPLICATE_ADMISSION_NUMBER");
      if (
        !payload.active &&
        activeEnrollments.some((r) => r.payload.studentId === entityId)
      )
        fail("ACTIVE_ENROLLMENTS_EXIST");
      break;
    case "guardian":
      if (
        !payload.active &&
        peers("studentGuardian").some(
          (r) => r.payload.guardianId === entityId && r.payload.active,
        )
      )
        fail("ACTIVE_GUARDIAN_LINKS_EXIST");
      break;
    case "studentGuardian":
      immutable(["studentId", "guardianId"]);
      const student = requireReference("student", payload.studentId);
      const guardian = requireReference("guardian", payload.guardianId);
      if (payload.active && (!student.active || !guardian.active))
        fail("INACTIVE_REFERENCE");
      if (
        peers(type).some(
          (r) =>
            r.payload.studentId === payload.studentId &&
            r.payload.guardianId === payload.guardianId,
        )
      )
        fail("DUPLICATE_GUARDIAN_LINK");
      break;
    case "enrollment": {
      immutable(["studentId", "academicYearId"]);
      const student = requireReference("student", payload.studentId);
      const classroom = requireReference("class", payload.classId);
      const parent = year();
      if (classroom.academicYearId !== payload.academicYearId)
        fail("CLASS_YEAR_MISMATCH");
      if (
        payload.enrolledOn < parent.startDate ||
        payload.enrolledOn > parent.endDate ||
        (payload.endedOn && payload.endedOn > parent.endDate)
      )
        fail("ENROLLMENT_OUTSIDE_ACADEMIC_YEAR");
      if (payload.status === "active") {
        if (!student.active || !classroom.active || parent.status !== "open")
          fail("INACTIVE_REFERENCE");
        if (
          activeEnrollments.some(
            (r) =>
              r.payload.studentId === payload.studentId &&
              r.payload.academicYearId === payload.academicYearId,
          )
        )
          fail("ACTIVE_ENROLLMENT_EXISTS");
        if (
          classroom.capacity !== null &&
          activeEnrollments.filter((r) => r.payload.classId === payload.classId)
            .length >= classroom.capacity
        )
          fail("CLASS_CAPACITY_EXCEEDED");
      }
      if (previous?.placements && !payload.placements)
        fail("PLACEMENT_HISTORY_REQUIRED");
      for (const segment of payload.placements ?? []) {
        if (
          segment.from > parent.endDate ||
          (segment.to && segment.to > parent.endDate)
        )
          fail("INVALID_PLACEMENT_HISTORY");
        if (
          requireReference("class", segment.classId).academicYearId !==
          payload.academicYearId
        )
          fail("CLASS_YEAR_MISMATCH");
        if (
          peers("enrollment").some(
            (r) =>
              r.payload.studentId === payload.studentId &&
              (r.payload.placements ?? []).some(
                (other) =>
                  segment.from <= (other.to ?? "9999-12-31") &&
                  other.from <= (segment.to ?? "9999-12-31"),
              ),
          )
        )
          fail("OVERLAPPING_PLACEMENTS");
      }
      if (
        peers("attendance").some(
          (r) =>
            r.payload.enrollmentId === entityId &&
            !r.payload.voided &&
            classOnDate(payload, r.payload.date) !== r.payload.classId,
        )
      )
        fail("ATTENDANCE_HISTORY_IN_USE");
      break;
    }
    case "attendanceSettings":
      if (peers(type).length) fail("DUPLICATE_ATTENDANCE_SETTINGS");
      if (
        previous &&
        previous.timeZone !== payload.timeZone &&
        peers("attendance").length
      )
        fail("ATTENDANCE_TIME_ZONE_IN_USE");
      break;
    case "attendance": {
      immutable(["studentId", "date"]);
      const settings = requireReference(
        "attendanceSettings",
        payload.settingsId,
      );
      const enrollment = requireReference("enrollment", payload.enrollmentId);
      const parent = year();
      const classroom = requireReference("class", payload.classId);
      requireReference("student", payload.studentId);
      if (
        enrollment.studentId !== payload.studentId ||
        enrollment.academicYearId !== payload.academicYearId ||
        classroom.academicYearId !== payload.academicYearId
      )
        fail("ATTENDANCE_REFERENCE_MISMATCH");
      if (!payload.voided) {
        if (payload.date > schoolDate(Date.now(), settings.timeZone))
          fail("FUTURE_ATTENDANCE");
        if (payload.date < parent.startDate || payload.date > parent.endDate)
          fail("ATTENDANCE_OUTSIDE_ACADEMIC_YEAR");
        if (!enrollment.placements) fail("PLACEMENT_HISTORY_REQUIRED");
        if (classOnDate(enrollment, payload.date) !== payload.classId)
          fail("ATTENDANCE_PLACEMENT_MISMATCH");
      }
      if (
        peers(type).some(
          (r) =>
            r.payload.studentId === payload.studentId &&
            r.payload.date === payload.date,
        )
      )
        fail("DUPLICATE_ATTENDANCE");
      break;
    }
    default:
      fail("UNKNOWN_ENTITY_TYPE");
  }
}

export function references(type, payload) {
  if (type === "term" || type === "class")
    return [{ entityType: "academicYear", entityId: payload.academicYearId }];
  if (type === "studentGuardian")
    return [
      { entityType: "student", entityId: payload.studentId },
      { entityType: "guardian", entityId: payload.guardianId },
    ];
  if (type === "enrollment")
    return [
      { entityType: "student", entityId: payload.studentId },
      { entityType: "class", entityId: payload.classId },
      { entityType: "academicYear", entityId: payload.academicYearId },
      ...(payload.placements ?? []).map((p) => ({
        entityType: "class",
        entityId: p.classId,
      })),
    ];
  if (type === "attendance")
    return [
      { entityType: "student", entityId: payload.studentId },
      { entityType: "enrollment", entityId: payload.enrollmentId },
      { entityType: "class", entityId: payload.classId },
      { entityType: "academicYear", entityId: payload.academicYearId },
      { entityType: "attendanceSettings", entityId: payload.settingsId },
    ];
  return [];
}

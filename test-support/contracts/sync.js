import {
  ALL_ENTITY_TYPES,
  DOMAIN_TYPES,
  normalizePayload,
  attendanceId,
} from "../../src/domain/index.js";
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
function sameValue(a, b) {
  if (Array.isArray(a))
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((value, index) => sameValue(value, b[index]))
    );
  if (a && typeof a === "object")
    return (
      b &&
      typeof b === "object" &&
      Object.keys(a).length === Object.keys(b).length &&
      Object.keys(a).every(
        (key) => Object.hasOwn(b, key) && sameValue(a[key], b[key]),
      )
    );
  return a === b;
}
export function isUuid(value) {
  return typeof value === "string" && uuidPattern.test(value);
}

export function validateRecord(record, schoolId) {
  if (
    !record ||
    record.schoolId !== schoolId ||
    !isUuid(record.entityId) ||
    !ALL_ENTITY_TYPES.includes(record.entityType) ||
    !Number.isSafeInteger(record.version) ||
    record.version < 0 ||
    record.version > 2_147_483_647 ||
    typeof record.deleted !== "boolean" ||
    (record.version === 0 && !record.deleted) ||
    (record.entityType === "school" &&
      (record.entityId !== schoolId || record.deleted))
  )
    throw new Error("INVALID_SYNC_RECORD");
  if (record.deleted) {
    if (record.payload !== null) throw new Error("INVALID_SYNC_RECORD");
  } else if (DOMAIN_TYPES.includes(record.entityType)) {
    const normalized = normalizePayload(record.entityType, record.payload);
    if (!sameValue(normalized, record.payload))
      throw new Error("INVALID_SYNC_RECORD");
    if (
      record.entityType === "attendance" &&
      record.entityId !==
        attendanceId(record.payload.studentId, record.payload.date)
    )
      throw new Error("INVALID_SYNC_RECORD");
    if (
      record.entityType === "attendanceSettings" &&
      record.entityId !== schoolId
    )
      throw new Error("INVALID_SYNC_RECORD");
  } else {
    const key = record.entityType === "school" ? "name" : "text";
    const value = record.payload?.[key];
    if (
      !record.payload ||
      Object.keys(record.payload).length !== 1 ||
      typeof value !== "string" ||
      !value.trim() ||
      value !== value.trim() ||
      value.length > (key === "name" ? 200 : 2000)
    )
      throw new Error("INVALID_SYNC_RECORD");
  }
  if (
    record.version > 0 &&
    (typeof record.updatedAt !== "string" ||
      !Number.isFinite(Date.parse(record.updatedAt)))
  )
    throw new Error("INVALID_SYNC_RECORD");
  return record;
}

export function validateServerOrigin(value) {
  const url = new URL(value);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/" ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ))
  ) {
    throw new Error("Server requires HTTPS, or HTTP on localhost");
  }
  return url.origin;
}

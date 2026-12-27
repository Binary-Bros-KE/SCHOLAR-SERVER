import * as v from "../validation.js";
import { fail } from "../errors.js";

export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const invalid = (field) => fail(400, "COHORT_INVALID_" + field);
const time = (x, field) =>
  typeof x === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(x) ? x : invalid(field);
function civilDate(x, field) {
  if (x === null || x === "" || x === undefined) return null;
  const d = typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? new Date(x + "T00:00:00Z") : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== x) invalid(field);
  return x;
}
// A cohort's details. The course is fixed once students join, so it is only read on create.
export function cohortInput(input, creating) {
  v.fields(
    input,
    creating
      ? ["name", "courseId", "tutorId", "schedule", "startDate", "endDate", "capacity"]
      : ["name", "tutorId", "schedule", "startDate", "endDate", "capacity"],
  );
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 80) invalid("NAME");
  v.fields(input.schedule, ["label", "days", "startTime", "endTime"]);
  const s = input.schedule;
  const label = typeof s.label === "string" ? s.label.trim() : "";
  if (label.length > 30) invalid("SCHEDULE");
  if (
    !Array.isArray(s.days) ||
    !s.days.length ||
    new Set(s.days).size !== s.days.length ||
    s.days.some((d) => !DAYS.includes(d))
  )
    invalid("DAYS");
  const startTime = time(s.startTime, "TIME"),
    endTime = time(s.endTime, "TIME");
  if (endTime <= startTime) invalid("TIME");
  const startDate = civilDate(input.startDate, "DATES"),
    endDate = civilDate(input.endDate, "DATES");
  if (startDate && endDate && endDate < startDate) invalid("DATES");
  if (
    input.capacity !== null &&
    (!Number.isSafeInteger(input.capacity) || input.capacity < 1 || input.capacity > 10000)
  )
    invalid("CAPACITY");
  return {
    name,
    ...(creating ? { courseId: v.uuid(input.courseId) } : {}),
    tutorId: input.tutorId === null ? null : v.uuid(input.tutorId),
    schedule: { label, days: DAYS.filter((d) => s.days.includes(d)), startTime, endTime },
    startDate,
    endDate,
    capacity: input.capacity,
  };
}

import * as v from "../validation.js";
import { fail } from "../errors.js";
export const COURSE_COLORS = [
  "blue",
  "purple",
  "green",
  "teal",
  "orange",
  "red",
  "brown",
  "slate",
];
// Percentages are handled as integer hundredths to avoid floating-point drift.
export function hundredths(value, { min = 0, max = 100 } = {}) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const h = Math.round(value * 100);
  if (Math.abs(h - value * 100) > 1e-6 || h < min * 100 || h > max * 100)
    return null;
  return h;
}
const optional = (value, max) => {
  if (value === "" || value == null) return "";
  if (typeof value !== "string" || value.trim().length > max)
    fail(400, "COURSE_INVALID");
  return value.trim();
};
export function coursePayload(input) {
  v.fields(input, [
    "name",
    "description",
    "duration",
    "feeMinor",
    "color",
    "exams",
  ]);
  if (typeof input.name !== "string" || !input.name.trim()) fail(400, "COURSE_INVALID");
  const name = input.name.trim();
  if (name.length > 120) fail(400, "COURSE_INVALID");
  if (
    !Number.isSafeInteger(input.feeMinor) ||
    input.feeMinor < 0 ||
    input.feeMinor > 100_000_000_00
  )
    fail(400, "COURSE_INVALID");
  if (!COURSE_COLORS.includes(input.color)) fail(400, "COURSE_INVALID");
  if (
    !Array.isArray(input.exams) ||
    input.exams.length < 1 ||
    input.exams.length > 20
  )
    fail(400, "COURSE_EXAMS_REQUIRED");
  const names = new Set(),
    ids = new Set();
  const exams = input.exams.map((exam) => {
    v.fields(exam, ["id", "name", "weight"]);
    const id = v.uuid(exam.id),
      examName =
        typeof exam.name === "string" ? exam.name.trim() : "",
      weight = hundredths(exam.weight, { min: 0.01 });
    if (!examName || examName.length > 100) fail(400, "COURSE_INVALID_EXAM");
    if (weight === null) fail(400, "COURSE_INVALID_WEIGHT");
    if (ids.has(id) || names.has(examName.toLowerCase()))
      fail(400, "COURSE_DUPLICATE_EXAM");
    ids.add(id);
    names.add(examName.toLowerCase());
    return { id, name: examName, weight: weight / 100 };
  });
  return {
    name,
    description: optional(input.description, 2000),
    duration: optional(input.duration, 60),
    feeMinor: input.feeMinor,
    color: input.color,
    exams,
  };
}
// Validates a student's scores against the course scheme; null clears a score.
export function courseScores(exams, input) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    fail(400, "COURSE_SCORE_INVALID");
  const known = new Set(exams.map((e) => e.id)),
    scores = {};
  for (const [examId, score] of Object.entries(input)) {
    if (!known.has(examId)) fail(400, "COURSE_EXAM_NOT_IN_SCHEME");
    if (score === null) scores[examId] = null;
    else {
      const h = hundredths(score);
      if (h === null) fail(400, "COURSE_SCORE_INVALID");
      scores[examId] = h / 100;
    }
  }
  return scores;
}
// Final grade = weighted average of the course's current exams: Σ(score × weight) ÷ Σ weight.
// Weights are independent per exam and need not total 100%.
export function courseGrade(exams, results) {
  let recorded = 0,
    earned = 0,
    weighted = 0;
  for (const exam of exams) {
    const score = results?.[exam.id];
    if (score == null) continue;
    const s = Math.round(Number(score) * 100),
      w = Math.round(exam.weight * 100);
    recorded++;
    earned += s * w;
    weighted += w;
  }
  const complete = recorded === exams.length && exams.length > 0;
  return {
    recorded,
    total: exams.length,
    complete,
    finalScore: complete ? Math.round(earned / weighted) / 100 : null,
    // The same average over the exams recorded so far, while results are outstanding.
    provisionalScore: weighted > 0 ? Math.round(earned / weighted) / 100 : null,
  };
}

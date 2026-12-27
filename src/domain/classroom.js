import * as v from "../validation.js";
import { fail } from "../errors.js";
import { DAYS } from "./cohort.js";

const invalid = (field) => fail(400, "CLASSROOM_INVALID_" + field);
const time = (x) => (typeof x === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(x) ? x : invalid("TIME"));
const text = (x, max, field, required = false) => {
  if (x === undefined || x === null) x = "";
  if (typeof x !== "string" || x.trim().length > max || (required && !x.trim())) invalid(field);
  return x.trim();
};
export function civilDate(x, field = "DATE") {
  const d = typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? new Date(x + "T00:00:00Z") : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== x) invalid(field);
  return x;
}
const instant = (x) => {
  if (x === null || x === undefined || x === "") return null;
  const d = typeof x === "string" ? new Date(x) : null;
  if (!d || Number.isNaN(d.getTime())) invalid("DATES");
  return d.toISOString();
};
export const LESSON_STATUSES = ["planned", "taught", "cancelled"];
export const ATTENDANCE = ["present", "late", "absent", "excused"];

export function lessonInput(input) {
  v.fields(input, ["lessonDate", "startTime", "endTime", "topic", "notes", "status"], ["lessonDate", "startTime", "endTime"]);
  const startTime = time(input.startTime),
    endTime = time(input.endTime);
  if (endTime <= startTime) invalid("TIME");
  const status = input.status ?? "planned";
  if (!LESSON_STATUSES.includes(status)) invalid("STATUS");
  return {
    lessonDate: civilDate(input.lessonDate),
    startTime,
    endTime,
    topic: text(input.topic, 160, "TOPIC"),
    notes: text(input.notes, 4000, "NOTES"),
    status,
  };
}

// Dates in [from, from + weeks) that fall on the cohort's class days and inside its dates.
export function timetableDates(schedule, from, weeks, { startDate, endDate }) {
  civilDate(from);
  if (!Number.isSafeInteger(weeks) || weeks < 1 || weeks > 12) invalid("WEEKS");
  const dates = [];
  for (let i = 0; i < weeks * 7; i++) {
    const d = new Date(from + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + i);
    const iso = d.toISOString().slice(0, 10),
      day = DAYS[(d.getUTCDay() + 6) % 7];
    if (!schedule.days.includes(day)) continue;
    if ((startDate && iso < startDate) || (endDate && iso > endDate)) continue;
    dates.push(iso);
  }
  return dates;
}

export const QUESTION_TYPES = ["choice", "truefalse", "short"];
export function quizInput(input) {
  v.fields(input, ["title", "instructions", "opensAt", "dueAt", "timeLimitMinutes", "questions"], ["title", "questions"]);
  const title = text(input.title, 120, "TITLE", true),
    opensAt = instant(input.opensAt),
    dueAt = instant(input.dueAt),
    // Minutes each student has from pressing Start; none for an untimed quiz.
    timeLimitMinutes = input.timeLimitMinutes ?? null;
  if (opensAt && dueAt && dueAt <= opensAt) invalid("DATES");
  if (timeLimitMinutes !== null && (!Number.isSafeInteger(timeLimitMinutes) || timeLimitMinutes < 1 || timeLimitMinutes > 600)) invalid("TIME_LIMIT");
  if (!Array.isArray(input.questions) || !input.questions.length || input.questions.length > 100) invalid("QUESTIONS");
  const ids = new Set();
  const questions = input.questions.map((q) => {
    v.fields(q, ["id", "type", "prompt", "points", "options", "answer"], ["id", "type", "prompt", "points"]);
    const id = v.uuid(q.id);
    if (ids.has(id)) invalid("QUESTIONS");
    ids.add(id);
    if (!QUESTION_TYPES.includes(q.type)) invalid("QUESTION");
    if (!Number.isSafeInteger(q.points) || q.points < 1 || q.points > 100) invalid("POINTS");
    const base = { id, type: q.type, prompt: text(q.prompt, 1000, "QUESTION", true), points: q.points };
    if (q.type === "choice") {
      if (!Array.isArray(q.options) || q.options.length < 2 || q.options.length > 8) invalid("OPTIONS");
      const options = q.options.map((o) => text(o, 300, "OPTIONS", true));
      if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) invalid("OPTIONS");
      if (!Number.isSafeInteger(q.answer) || q.answer < 0 || q.answer >= options.length) invalid("ANSWER");
      return { ...base, options, answer: q.answer };
    }
    if (q.options !== undefined) invalid("OPTIONS");
    if (q.type === "truefalse") {
      if (typeof q.answer !== "boolean") invalid("ANSWER");
      return { ...base, answer: q.answer };
    }
    // A written answer's "answer" is an optional model answer to guide marking.
    return { ...base, answer: text(q.answer, 1000, "ANSWER") };
  });
  return {
    title,
    instructions: text(input.instructions, 2000, "INSTRUCTIONS"),
    opensAt,
    dueAt,
    timeLimitMinutes,
    questions,
    totalPoints: questions.reduce((n, q) => n + q.points, 0),
  };
}

// A student's answers: a choice index, true/false, or text. Unanswered questions are left out.
export function answersInput(questions, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid("ANSWERS");
  const byId = new Map(questions.map((q) => [q.id, q])),
    answers = {};
  for (const [id, value] of Object.entries(input)) {
    const q = byId.get(id);
    if (!q) invalid("ANSWERS");
    if (value === null || value === "") continue;
    if (q.type === "choice" && !(Number.isSafeInteger(value) && value >= 0 && value < q.options.length)) invalid("ANSWERS");
    if (q.type === "truefalse" && typeof value !== "boolean") invalid("ANSWERS");
    if (q.type === "short" && (typeof value !== "string" || value.length > 4000)) invalid("ANSWERS");
    answers[id] = q.type === "short" ? value.trim() : value;
  }
  return answers;
}

// Choice and true/false questions mark themselves; written answers wait for the tutor.
export function autoMarks(questions, answers) {
  const marks = {};
  for (const q of questions)
    if (q.type !== "short") marks[q.id] = answers[q.id] === q.answer ? q.points : 0;
    // An unanswered written question scores nothing and needs no marking.
    else if (!answers[q.id]) marks[q.id] = 0;
  return marks;
}
export const fullyMarked = (questions, marks) => questions.every((q) => Number.isSafeInteger(marks[q.id]));
export const markTotal = (questions, marks) => questions.reduce((n, q) => n + (marks[q.id] ?? 0), 0);

// The tutor's marks for written answers: whole points from 0 to the question's value.
export function manualMarks(questions, input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid("MARKS");
  const byId = new Map(questions.map((q) => [q.id, q])),
    marks = {};
  for (const [id, value] of Object.entries(input)) {
    const q = byId.get(id);
    if (!q || q.type !== "short") invalid("MARKS");
    if (!Number.isSafeInteger(value) || value < 0 || value > q.points) invalid("MARKS");
    marks[id] = value;
  }
  return marks;
}

// What a student sees of a quiz: no answers until results are released.
export function studentQuestions(questions, reveal) {
  return questions.map(({ answer, ...q }) => (reveal ? { ...q, answer } : q));
}

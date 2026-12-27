import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  coursePayload,
  courseScores,
  courseGrade,
} from "../../src/domain/courses.js";

const exams = (...weights) =>
  weights.map((weight, i) => ({ id: randomUUID(), name: "Exam " + i, weight }));
const course = (overrides = {}) => ({
  name: "Professional Barista Course",
  description: "Espresso, milk and filter brewing.",
  duration: "5 weeks",
  feeMinor: 3500000,
  color: "blue",
  exams: exams(40, 35, 25),
  ...overrides,
});

test("an exam scheme needs named exams with independent weights", () => {
  const p = coursePayload(course());
  assert.equal(p.exams.length, 3);
  assert.equal(p.name, "Professional Barista Course");
  // Weights need not total 100%.
  assert.deepEqual(coursePayload(course({ exams: exams(100, 84, 75) })).exams.map((e) => e.weight), [100, 84, 75]);
  assert.deepEqual(coursePayload(course({ exams: exams(50, 40) })).exams.map((e) => e.weight), [50, 40]);
  for (const [bad, code] of [
    [{ exams: [] }, "COURSE_EXAMS_REQUIRED"],
    [{ exams: exams(100, 0) }, "COURSE_INVALID_WEIGHT"],
    [{ exams: exams(100.01) }, "COURSE_INVALID_WEIGHT"],
    [{ exams: exams(50.005, 49.995) }, "COURSE_INVALID_WEIGHT"],
    [{ exams: [{ id: randomUUID(), name: "Theory", weight: 50 }, { id: randomUUID(), name: "theory", weight: 50 }] }, "COURSE_DUPLICATE_EXAM"],
    [{ name: " " }, "COURSE_INVALID"],
    [{ color: "pink" }, "COURSE_INVALID"],
    [{ feeMinor: 12.5 }, "COURSE_INVALID"],
  ])
    assert.throws(() => coursePayload(course(bad)), { code }, JSON.stringify(bad));
});

test("scores must belong to the course scheme and lie between 0 and 100", () => {
  const scheme = exams(50, 50);
  assert.deepEqual(courseScores(scheme, { [scheme[0].id]: 84.5, [scheme[1].id]: null }), {
    [scheme[0].id]: 84.5,
    [scheme[1].id]: null,
  });
  assert.throws(() => courseScores(scheme, { [randomUUID()]: 50 }), { code: "COURSE_EXAM_NOT_IN_SCHEME" });
  for (const bad of [101, -1, 50.001, "80"])
    assert.throws(() => courseScores(scheme, { [scheme[0].id]: bad }), { code: "COURSE_SCORE_INVALID" });
});

test("final grades are the weighted average of the course exams", () => {
  const [theory, espresso, filter] = exams(40, 35, 25);
  const scheme = [theory, espresso, filter];
  // Theory 100%, Espresso 84%, Filter 75% → 40 + 29.4 + 18.75 = 88.15
  const all = { [theory.id]: 100, [espresso.id]: 84, [filter.id]: 75 };
  assert.deepEqual(courseGrade(scheme, all), {
    recorded: 3,
    total: 3,
    complete: true,
    finalScore: 88.15,
    provisionalScore: 88.15,
  });
  const partial = courseGrade(scheme, { [theory.id]: 100, [filter.id]: 75 });
  assert.equal(partial.complete, false);
  assert.equal(partial.finalScore, null);
  assert.equal(partial.provisionalScore, 90.38); // (100×40 + 75×25) / 65
  // Results for exams no longer in the scheme are ignored.
  assert.equal(courseGrade([theory], { ...all }).finalScore, 100);
  assert.equal(courseGrade(scheme, {}).provisionalScore, null);
  // Weights 100/84/75: (80×100 + 90×84 + 70×75) / 259 = 80.35
  const [t, e, f] = exams(100, 84, 75);
  assert.equal(courseGrade([t, e, f], { [t.id]: 80, [e.id]: 90, [f.id]: 70 }).finalScore, 80.35);
});

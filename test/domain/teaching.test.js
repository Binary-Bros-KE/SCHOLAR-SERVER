import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  teachingPlan,
  weightedResult,
  enrollmentOnDay,
} from "../../src/domain/teaching.js";
test("assessment percentages use exact rational arithmetic and one final rounding", () => {
  const a = {
      id: randomUUID(),
      name: "Quiz",
      date: "2026-01-01",
      maxScoreMinor: 300,
      weightBasisPoints: 4000,
    },
    b = {
      ...a,
      id: randomUUID(),
      name: "Exam",
      maxScoreMinor: 700,
      weightBasisPoints: 6000,
    };
  const plan = teachingPlan([a, b]),
    marks = [
      { assessment_id: a.id, state: "scored", score_minor: 100 },
      { assessment_id: b.id, state: "scored", score_minor: 300 },
    ];
  assert.equal(weightedResult(plan, marks), 3905);
  assert.throws(() => weightedResult(plan, marks.slice(0, 1)), /INCOMPLETE/);
  assert.throws(
    () => weightedResult([{ ...a, weightBasisPoints: 9000 }], marks),
    /WEIGHTS/,
  );
  assert.throws(() => teachingPlan([a, { ...b, id: a.id }]), /INVALID_PLAN/);
  assert.throws(
    () => teachingPlan([{ ...a, weightBasisPoints: 10001 }]),
    /INVALID_PLAN/,
  );
  assert.equal(
    weightedResult(
      [a, b],
      [
        { assessment_id: a.id, state: "absent", score_minor: null },
        { assessment_id: b.id, state: "scored", score_minor: 700 },
      ],
    ),
    6000,
  );
});
test("attendance follows historical enrollment intervals rather than assuming continuous placement", () => {
  const course = {
      history: [
        { at: "2026-01-03T00:00:00Z", action: "course.enroll" },
        { at: "2026-01-10T00:00:00Z", action: "course.withdraw" },
        { at: "2026-01-20T00:00:00Z", action: "course.enroll" },
      ],
    },
    day = (d) => d.toISOString().slice(0, 10);
  assert.equal(enrollmentOnDay(course, "2026-01-02", day), false);
  assert.equal(enrollmentOnDay(course, "2026-01-05", day), true);
  assert.equal(enrollmentOnDay(course, "2026-01-15", day), false);
  assert.equal(enrollmentOnDay(course, "2026-01-20", day), true);
});

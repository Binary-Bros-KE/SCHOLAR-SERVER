import test from "node:test";
import assert from "node:assert/strict";
import { evaluateCompletion as evaluate } from "../../src/domain/completion.js";
const curriculum = () => ({
  units: [
    {
      unitId: "a",
      requirement: "required",
      creditHundredths: 300,
      electiveGroup: null,
    },
    {
      unitId: "b",
      requirement: "required",
      creditHundredths: 100,
      electiveGroup: null,
    },
  ],
});
const policy = () => ({
  gpa: true,
  bands: [
    { label: "F", minimumHundredths: 0, pass: false, pointsHundredths: 0 },
    { label: "P", minimumHundredths: 5000, pass: true, pointsHundredths: 200 },
    { label: "A", minimumHundredths: 7500, pass: true, pointsHundredths: 400 },
  ],
  completion: {
    minimumCreditsHundredths: 400,
    recognizedLearning: "count_credits",
  },
});
const course = (unit, score) => ({
  unit_id: unit,
  status: "registered",
  publication_id: "published",
  score: String(score),
});
test("completion credits and GPA use exact weights; failed grades contribute zero points without earning credits", () => {
  const r = evaluate(
    curriculum(),
    policy(),
    [course("a", 7500), course("b", 5000)],
    [],
  );
  assert.equal(r.ready, true);
  assert.equal(r.earnedCreditsHundredths, "400");
  assert.equal(r.gpaHundredths, 350);
  const failed = evaluate(
    curriculum(),
    policy(),
    [course("a", 4999), course("b", 5000)],
    [],
  );
  assert.equal(failed.ready, false);
  assert.equal(failed.earnedCreditsHundredths, "100");
  assert.equal(failed.gpaHundredths, 50);
  const c = curriculum();
  c.units[0].creditHundredths = 1;
  c.units[1].creditHundredths = 2;
  assert.equal(
    evaluate(c, policy(), [course("a", 7500), course("b", 5000)], [])
      .gpaHundredths,
    267,
  );
});
test("recognized learning satisfies requirements, contributes only configured credits and never GPA points", () => {
  const p = policy(),
    prior = [{ unit_id: "a", valid: true }],
    courses = [course("b", 5000)];
  let r = evaluate(curriculum(), p, courses, prior);
  assert.equal(r.ready, true);
  assert.equal(r.gpaHundredths, 200);
  p.completion.recognizedLearning = "exclude_credits";
  r = evaluate(curriculum(), p, courses, prior);
  assert.equal(r.earnedCreditsHundredths, "100");
  assert.equal(r.ready, false);
  assert.equal(
    evaluate(curriculum(), policy(), courses, [{ unit_id: "a", valid: false }])
      .ready,
    false,
  );
});
test("unpublished results, missing credits, repeated evidence, electives and out-of-curriculum data cannot auto approve", () => {
  const courses = [course("a", 7500), course("b", 7500)];
  const unpublished = structuredClone(courses);
  unpublished[0].publication_id = null;
  assert.equal(
    evaluate(curriculum(), policy(), unpublished, []).gpaHundredths,
    null,
  );
  const c = curriculum();
  c.units[0].creditHundredths = null;
  const missing = evaluate(c, policy(), courses, []);
  assert.equal(missing.ready, false);
  assert.equal(missing.gpaHundredths, null);
  for (const r of [
    evaluate(curriculum(), policy(), [...courses, course("a", 5000)], []),
    evaluate(curriculum(), policy(), courses, [{ unit_id: "a", valid: true }]),
    evaluate(curriculum(), policy(), [...courses, course("outside", 9000)], []),
  ]) {
    assert.equal(r.ready, false);
    assert.equal(r.gpaHundredths, null);
    assert.ok(r.flags.length);
  }
  const elective = curriculum();
  elective.units[1].requirement = "elective";
  elective.units[1].electiveGroup = "Options";
  assert.equal(evaluate(elective, policy(), courses, []).ready, false);
  const withdrawn = course("a", 7500);
  withdrawn.status = "withdrawn";
  assert.equal(
    evaluate(curriculum(), policy(), [withdrawn, course("b", 7500)], []).ready,
    false,
  );
});

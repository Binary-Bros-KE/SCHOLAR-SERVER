import test from "node:test";
import assert from "node:assert/strict";
import { gradingPolicy, gradeScore } from "../../src/domain/grading.js";
const sample = () => ({
  name: "Test scale",
  gpa: true,
  bands: [
    { label: "F", minimumHundredths: 0, pass: false, pointsHundredths: 0 },
    { label: "P", minimumHundredths: 5000, pass: true, pointsHundredths: 200 },
    { label: "A", minimumHundredths: 7500, pass: true, pointsHundredths: 400 },
  ],
  completion: {
    minimumCreditsHundredths: 12000,
    recognizedLearning: "count_credits",
    requireAllRequiredUnits: true,
    approval: "registrar",
  },
});
test("exact grading boundaries including hundredths and full marks", () => {
  const p = gradingPolicy(sample());
  for (const [score, label] of [
    [0, "F"],
    [4999, "F"],
    [5000, "P"],
    [7499, "P"],
    [7500, "A"],
    [10000, "A"],
  ])
    assert.equal(gradeScore(p, score).label, label);
  for (const score of [-1, 10001, 49.5, NaN, "5000"])
    assert.throws(() => gradeScore(p, score));
});
test("policy validation rejects gaps at zero, duplicate labels/thresholds, non-monotonic outcomes and undeclared credit rules", () => {
  const changes = [
    (p) => (p.bands[0].minimumHundredths = 1),
    (p) => (p.bands[1].label = "f"),
    (p) => (p.bands[1].minimumHundredths = 0),
    (p) => (p.bands[2].pass = false),
    (p) => (p.bands[2].pointsHundredths = 100),
    (p) => (p.completion.requireAllRequiredUnits = false),
    (p) => (p.completion.approval = "automatic"),
    (p) => (p.completion.minimumCreditsHundredths = 0.5),
    (p) => (p.extra = true),
  ];
  for (const mutate of changes) {
    const p = sample();
    mutate(p);
    assert.throws(() => gradingPolicy(p));
  }
  const p = sample();
  p.gpa = false;
  assert.throws(() => gradingPolicy(p));
  p.bands.forEach((b) => (b.pointsHundredths = null));
  assert.equal(gradingPolicy(p).gpa, false);
});

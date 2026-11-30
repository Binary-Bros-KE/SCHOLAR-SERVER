import { fail } from "../errors.js";
import * as v from "../validation.js";
const integer = (x, max) => {
  if (!Number.isSafeInteger(x) || x < 0 || x > max)
    fail(400, "INVALID_GRADING_POLICY");
  return x;
};
export function gradingPolicy(input) {
  v.fields(input, ["name", "bands", "gpa", "completion"]);
  const name = v.text(input.name, 120);
  if (
    typeof input.gpa !== "boolean" ||
    !Array.isArray(input.bands) ||
    input.bands.length < 2 ||
    input.bands.length > 20
  )
    fail(400, "INVALID_GRADING_POLICY");
  const labels = new Set();
  const bands = input.bands
    .map((b) => {
      v.fields(b, ["label", "minimumHundredths", "pass", "pointsHundredths"]);
      const label = v.text(b.label, 30);
      if (labels.has(label.toLowerCase()) || typeof b.pass !== "boolean")
        fail(400, "INVALID_GRADING_POLICY");
      labels.add(label.toLowerCase());
      integer(b.minimumHundredths, 10000);
      if (input.gpa) integer(b.pointsHundredths, 1000);
      else if (b.pointsHundredths !== null) fail(400, "INVALID_GRADING_POLICY");
      return {
        label,
        minimumHundredths: b.minimumHundredths,
        pass: b.pass,
        pointsHundredths: b.pointsHundredths,
      };
    })
    .sort((a, b) => a.minimumHundredths - b.minimumHundredths);
  if (
    bands[0].minimumHundredths !== 0 ||
    !bands.some((b) => b.pass) ||
    !bands.some((b) => !b.pass)
  )
    fail(400, "INVALID_GRADING_POLICY");
  for (let i = 1; i < bands.length; i++) {
    if (
      bands[i].minimumHundredths === bands[i - 1].minimumHundredths ||
      (bands[i - 1].pass && !bands[i].pass) ||
      (input.gpa && bands[i].pointsHundredths < bands[i - 1].pointsHundredths)
    )
      fail(400, "INVALID_GRADING_POLICY");
  }
  const c = input.completion;
  v.fields(c, [
    "minimumCreditsHundredths",
    "recognizedLearning",
    "requireAllRequiredUnits",
    "approval",
  ]);
  integer(c.minimumCreditsHundredths, 10000000);
  if (
    !["count_credits", "exclude_credits"].includes(c.recognizedLearning) ||
    c.requireAllRequiredUnits !== true ||
    c.approval !== "registrar"
  )
    fail(400, "INVALID_GRADING_POLICY");
  return { name, bands, gpa: input.gpa, completion: { ...c } };
}
// Bands are inclusive at the lower bound. Percentages use exact integer hundredths.
export function gradeScore(policy, scoreHundredths) {
  integer(scoreHundredths, 10000);
  const band = [...policy.bands]
    .reverse()
    .find((b) => scoreHundredths >= b.minimumHundredths);
  return {
    scoreHundredths,
    label: band.label,
    pass: band.pass,
    pointsHundredths: band.pointsHundredths,
  };
}

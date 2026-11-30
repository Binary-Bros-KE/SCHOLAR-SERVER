import { gradeScore } from "./grading.js";
// Deliberately conservative: ambiguous attempts/electives need institutional rules,
// rather than silently selecting an outcome. Credits are exact integer hundredths.
export function evaluateCompletion(curriculum, policy, courses, priorLearning) {
  const blockers = [],
    flags = [];
  let earned = 0n,
    weighted = 0n,
    gpaCredits = 0n;
  if (!curriculum.units.length) blockers.push("The curriculum has no units.");
  const units = curriculum.units.map((unit) => {
    const name = unit.name ?? unit.unitId;
    const attempts = courses.filter(
      (c) => c.unit_id === unit.unitId && c.status === "registered",
    );
    const recognized = priorLearning.some(
      (p) => p.unit_id === unit.unitId && p.valid,
    );
    const repeated = attempts.length > 1 || (recognized && attempts.length > 0);
    if (repeated)
      flags.push("Repeated or overlapping evidence for unit " + name + ".");
    const attempt = !repeated && attempts.length === 1 ? attempts[0] : null;
    const score =
      attempt?.publication_id && /^\d+$/.test(String(attempt.score))
        ? Number(attempt.score)
        : null;
    const grade =
      score !== null && score <= 10000 ? gradeScore(policy, score) : null;
    const satisfied = !repeated && (recognized || grade?.pass === true);
    if (unit.requirement === "required" && !satisfied)
      blockers.push("Required unit not satisfied: " + name + ".");
    if (attempt && !grade)
      blockers.push("Published result missing for unit " + name + ".");
    const validCredits =
      Number.isSafeInteger(unit.creditHundredths) && unit.creditHundredths >= 0;
    if (!validCredits)
      blockers.push("Credit value is missing for unit " + name + ".");
    if (unit.requirement === "elective")
      flags.push(
        "Elective requirements need review: " + unit.electiveGroup + ".",
      );
    const credits = validCredits ? BigInt(unit.creditHundredths) : 0n;
    if (
      satisfied &&
      (!recognized || policy.completion.recognizedLearning === "count_credits")
    )
      earned += credits;
    if (!repeated && !recognized && grade && validCredits && policy.gpa) {
      weighted += credits * BigInt(grade.pointsHundredths);
      gpaCredits += credits;
    }
    return {
      unitId: unit.unitId,
      name,
      requirement: unit.requirement,
      electiveGroup: unit.electiveGroup,
      creditHundredths: unit.creditHundredths,
      recognized,
      repeated,
      attempts,
      grade,
      satisfied,
    };
  });
  const known = new Set(curriculum.units.map((u) => u.unitId));
  if (
    courses.some((c) => !known.has(c.unit_id)) ||
    priorLearning.some((p) => p.valid && !known.has(p.unit_id))
  )
    flags.push("Evidence exists outside this curriculum.");
  if (earned < BigInt(policy.completion.minimumCreditsHundredths))
    blockers.push("Minimum credit total has not been reached.");
  // GPA is withheld for ambiguous units and missing/unpublished results. No prior-learning grade points.
  const gpaHundredths =
    policy.gpa &&
    gpaCredits > 0n &&
    !flags.length &&
    !units.some(
      (u) => u.creditHundredths === null || (u.attempts.length && !u.grade),
    )
      ? Number((weighted * 2n + gpaCredits) / (gpaCredits * 2n))
      : null;
  return {
    units,
    earnedCreditsHundredths: earned.toString(),
    gpaHundredths,
    blockers: [...new Set(blockers)],
    flags: [...new Set(flags)],
    ready: blockers.length === 0 && flags.length === 0,
  };
}

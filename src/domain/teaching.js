const bad = (code) => {
  throw Object.assign(new Error(code), { code });
};
export function teachingPlan(assessments) {
  if (!Array.isArray(assessments) || assessments.length > 30)
    bad("TEACHING_INVALID_PLAN");
  const ids = new Set();
  let total = 0;
  const result = assessments.map((a) => {
    if (
      !a ||
      Object.keys(a).sort().join(",") !==
        "date,id,maxScoreMinor,name,weightBasisPoints" ||
      typeof a.id !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        a.id,
      ) ||
      ids.has(a.id.toLowerCase()) ||
      typeof a.name !== "string" ||
      !a.name.trim() ||
      a.name.length > 100 ||
      !Number.isSafeInteger(a.maxScoreMinor) ||
      a.maxScoreMinor < 1 ||
      a.maxScoreMinor > 1000000 ||
      !Number.isSafeInteger(a.weightBasisPoints) ||
      a.weightBasisPoints < 1 ||
      a.weightBasisPoints > 10000 ||
      typeof a.date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(a.date) ||
      !Number.isFinite(Date.parse(a.date)) ||
      new Date(a.date).toISOString().slice(0, 10) !== a.date
    )
      bad("TEACHING_INVALID_PLAN");
    ids.add(a.id.toLowerCase());
    total += a.weightBasisPoints;
    return {
      ...a,
      id: a.id.toLowerCase(),
      name: a.name.trim().normalize("NFKC"),
    };
  });
  if (total > 10000) bad("TEACHING_INVALID_WEIGHTS");
  return result;
}
export function weightedResult(assessments, marks) {
  if (
    !assessments.length ||
    assessments.reduce((s, a) => s + a.weightBasisPoints, 0) !== 10000
  )
    bad("TEACHING_WEIGHTS_INCOMPLETE");
  let numerator = 0n,
    denominator = 1n;
  const gcd = (a, b) => {
    while (b) {
      const remainder = a % b;
      a = b;
      b = remainder;
    }
    return a;
  };
  for (const a of assessments) {
    const m = marks.find((m) => m.assessment_id === a.id);
    if (
      !m ||
      !["scored", "absent"].includes(m.state) ||
      (m.state === "scored" &&
        (!Number.isSafeInteger(m.score_minor) ||
          m.score_minor < 0 ||
          m.score_minor > a.maxScoreMinor))
    )
      bad("TEACHING_MARKS_INCOMPLETE");
    const score = BigInt(m.state === "absent" ? 0 : m.score_minor),
      max = BigInt(a.maxScoreMinor);
    numerator =
      numerator * max + score * BigInt(a.weightBasisPoints) * denominator;
    denominator *= max;
    const divisor = gcd(numerator, denominator);
    numerator /= divisor;
    denominator /= divisor;
  }
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}
export function enrollmentOnDay(course, day, toDay) {
  let start = null;
  for (const h of course.history) {
    const date = toDay(new Date(h.at));
    if (h.action === "course.enroll") start = date;
    else if (
      ["course.withdraw", "program.withdrawal"].includes(h.action) &&
      start
    ) {
      if (day >= start && day <= date) return true;
      start = null;
    }
  }
  return start !== null && day >= start;
}

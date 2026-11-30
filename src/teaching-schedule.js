import { fail } from "./errors.js";
export async function assertOfferingSchedule(c, s, offeringId = null) {
  if (
    !(await c.query("SELECT to_regclass('teaching_meetings') AS name")).rows[0]
      .name
  )
    return;
  const meetings = (
    await c.query(
      "SELECT m.*,o.payload->>'campusId' AS campus,p.payload->>'teachingStart' AS teaching_start,p.payload->>'teachingEnd' AS teaching_end,p.payload->>'startDate' AS period_start,p.payload->>'endDate' AS period_end FROM teaching_meetings m JOIN academic_entities o ON o.school_id=m.school_id AND o.id=m.offering_id JOIN academic_entities p ON p.school_id=o.school_id AND p.id=(o.payload->>'periodId')::uuid WHERE m.school_id=$1 AND m.active LIMIT 2001",
      [s],
    )
  ).rows;
  if (meetings.length > 2000) fail(413, "TEACHING_CONTEXT_LIMIT");
  const tutors = (
    await c.query(
      "SELECT t.offering_id,t.user_id AS person FROM offering_tutors t JOIN memberships m ON m.school_id=t.school_id AND m.user_id=t.user_id AND m.active JOIN workspace_assignments a ON a.school_id=t.school_id AND a.user_id=t.user_id AND a.workspace='tutor' AND a.role='tutor' WHERE t.school_id=$1 AND t.active LIMIT 50001",
      [s],
    )
  ).rows;
  const students = (
    await c.query(
      "SELECT offering_id,student_id AS person FROM course_registrations WHERE school_id=$1 AND status='registered' LIMIT 50001",
      [s],
    )
  ).rows;
  if (tutors.length > 50000 || students.length > 50000)
    fail(413, "TEACHING_CONTEXT_LIMIT");
  function map(rows) {
    const result = new Map();
    for (const r of rows) {
      if (!result.has(r.offering_id)) result.set(r.offering_id, new Set());
      result.get(r.offering_id).add(r.person);
    }
    return result;
  }
  const teacherMap = map(tutors),
    studentMap = map(students),
    intersects = (m, a, b) =>
      [...(m.get(a) ?? [])].some((id) => m.get(b)?.has(id));
  function overlaps(a, b) {
    if (
      a.weekday !== b.weekday ||
      a.start_minute >= b.end_minute ||
      b.start_minute >= a.end_minute
    )
      return false;
    const start = [
        a.teaching_start ?? a.period_start,
        b.teaching_start ?? b.period_start,
      ]
        .sort()
        .at(-1),
      end = [
        a.teaching_end ?? a.period_end,
        b.teaching_end ?? b.period_end,
      ].sort()[0];
    if (start > end) return false;
    const date = new Date(start + "T00:00:00Z"),
      offset = (a.weekday - (date.getUTCDay() || 7) + 7) % 7;
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10) <= end;
  }
  for (let i = 0; i < meetings.length; i++)
    for (let j = i + 1; j < meetings.length; j++) {
      const a = meetings[i],
        b = meetings[j];
      if (
        offeringId &&
        a.offering_id !== offeringId &&
        b.offering_id !== offeringId
      )
        continue;
      if (!overlaps(a, b)) continue;
      if (a.offering_id === b.offering_id)
        fail(409, "TEACHING_TIMETABLE_CONFLICT");
      if (a.campus === b.campus && a.location_key === b.location_key)
        fail(409, "TEACHING_ROOM_CONFLICT");
      if (intersects(teacherMap, a.offering_id, b.offering_id))
        fail(409, "TEACHING_TUTOR_CONFLICT");
      if (intersects(studentMap, a.offering_id, b.offering_id))
        fail(409, "TEACHING_STUDENT_CONFLICT");
    }
}
export async function assertTeachingEnrollment(c, s, offeringId) {
  if (
    !(await c.query("SELECT to_regclass('teaching_publications') AS name"))
      .rows[0].name
  )
    return;
  if (
    (
      await c.query(
        "SELECT 1 FROM teaching_publications WHERE school_id=$1 AND offering_id=$2 AND status='published'",
        [s, offeringId],
      )
    ).rowCount
  )
    fail(409, "TEACHING_RESULTS_PUBLISHED");
  await assertOfferingSchedule(c, s, offeringId);
}

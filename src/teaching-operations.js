import * as v from "./validation.js";
import { fail } from "./errors.js";
import { enrollmentOnDay } from "./domain/teaching.js";
const toDay = (d) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
export function teachingDate(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value ||
    value < "0001-01-01" ||
    value > "9999-12-25"
  )
    fail(400, "INVALID_INPUT");
  return value;
}
export function createTeachingOperations({ within }) {
  return {
    teachingOperations(token, s, context, query = {}) {
      const after = query.after == null ? null : v.uuid(query.after),
        search = String(query.search ?? "").trim();
      if (search.length > 200) fail(400, "INVALID_INPUT");
      if (query.day != null) teachingDate(query.day);
      return within(token, s, context, async (c, who) => {
        if (who.role === "student") fail(403, "FORBIDDEN");
        const {
          rows: [clock],
        } = await c.query(
          "SELECT now() AS checked_at,to_char(now() AT TIME ZONE 'Africa/Nairobi','YYYY-MM-DD') AS school_day",
        );
        const day = query.day ?? clock.school_day;
        const { rows } = await c.query(
          `SELECT o.id,o.payload,u.payload->>'name' AS unit_name,p.payload AS period,ca.payload->>'name' AS campus_name,
        (SELECT count(*)::text FROM offering_tutors t JOIN memberships m ON m.school_id=t.school_id AND m.user_id=t.user_id AND m.active JOIN workspace_assignments w ON w.school_id=t.school_id AND w.user_id=t.user_id AND w.workspace='tutor' AND w.role='tutor' WHERE t.school_id=o.school_id AND t.offering_id=o.id AND t.active) AS tutors
        FROM academic_entities o JOIN academic_entities u ON u.school_id=o.school_id AND u.id=(o.payload->>'unitId')::uuid AND u.kind='unit'
        JOIN academic_entities p ON p.school_id=o.school_id AND p.id=(o.payload->>'periodId')::uuid AND p.kind='period'
        JOIN academic_entities ca ON ca.school_id=o.school_id AND ca.id=(o.payload->>'campusId')::uuid AND ca.kind='campus'
        WHERE o.school_id=$1 AND o.kind='offering' AND o.payload->>'status'='open' AND ($2::uuid IS NULL OR o.id>$2)
        AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',o.payload->>'section',u.payload->>'name',p.payload->>'name',ca.payload->>'name')))>0)
        AND ($4 IN ('super_admin','academic_admin') OR EXISTS(SELECT 1 FROM offering_tutors t WHERE t.school_id=o.school_id AND t.offering_id=o.id AND t.user_id=$5 AND t.active)) ORDER BY o.id LIMIT 26`,
          [s, after, search, who.role, who.userId],
        );
        const records = [];
        for (const o of rows.slice(0, 25)) {
          if (
            who.role === "tutor" &&
            !(
              await c.query(
                "SELECT 1 FROM offering_tutors WHERE school_id=$1 AND offering_id=$2 AND user_id=$3 AND active FOR SHARE",
                [s, o.id, who.userId],
              )
            ).rowCount
          )
            fail(403, "FORBIDDEN");
          const {
            rows: [r],
          } = await c.query(
            `SELECT
          COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (SELECT cr.id,cr.status,cr.history,pr.status AS program_status,(st.payload->>'active')::boolean AS identity_active FROM course_registrations cr JOIN student_program_registrations pr ON pr.school_id=cr.school_id AND pr.id=cr.registration_id JOIN sync_records st ON st.school_id=cr.school_id AND st.entity_type='student' AND st.entity_id=cr.student_id AND NOT st.deleted WHERE cr.school_id=$1 AND cr.offering_id=$2 ORDER BY cr.id LIMIT 501) x),'[]') AS roster,
          COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (SELECT course_id,status FROM teaching_attendance WHERE school_id=$1 AND offering_id=$2 AND day=$3::date LIMIT 501) x),'[]') AS attendance,
          COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (SELECT assessment_id,course_id FROM teaching_marks WHERE school_id=$1 AND offering_id=$2 LIMIT 15001) x),'[]') AS marks,
          COALESCE((SELECT jsonb_agg(to_jsonb(x)) FROM (SELECT id,weekday,start_minute,end_minute,location FROM teaching_meetings WHERE school_id=$1 AND offering_id=$2 AND active ORDER BY weekday,start_minute,id LIMIT 101) x),'[]') AS meetings,
          COALESCE((SELECT payload FROM teaching_plans WHERE school_id=$1 AND offering_id=$2),'[]') AS plan,
          EXISTS(SELECT 1 FROM teaching_publications WHERE school_id=$1 AND offering_id=$2 AND status='published') AS published`,
            [s, o.id, day],
          );
          if (
            r.roster.length > 500 ||
            r.attendance.length > 500 ||
            r.marks.length > 15000 ||
            r.meetings.length > 100
          )
            fail(413, "TEACHING_CONTEXT_LIMIT");
          const eligible = r.roster.filter((x) =>
              enrollmentOnDay(x, day, toDay),
            ),
            ids = new Set(eligible.map((x) => x.id));
          const tallies = { present: 0, absent: 0, late: 0, excused: 0 };
          for (const a of r.attendance)
            if (ids.has(a.course_id)) tallies[a.status]++;
          const marked = Object.values(tallies).reduce((a, b) => a + b, 0);
          const current = r.roster.filter(
              (x) =>
                x.status === "registered" &&
                x.program_status === "active" &&
                x.identity_active,
            ),
            due = r.plan.filter((a) => a.date <= day),
            markKeys = new Set(
              r.marks.map((m) => m.assessment_id + ":" + m.course_id),
            );
          const missing = due.reduce(
            (n, a) =>
              n +
              current.filter((x) => !markKeys.has(a.id + ":" + x.id)).length,
            0,
          );
          const first = o.period.teachingStart ?? o.period.startDate,
            last = o.period.teachingEnd ?? o.period.endDate;
          const sessions = [];
          for (let n = 0; n < 7; n++) {
            const d = new Date(day + "T00:00:00Z");
            d.setUTCDate(d.getUTCDate() + n);
            const date = d.toISOString().slice(0, 10),
              weekday = d.getUTCDay() || 7;
            if (date < first || date > last) continue;
            for (const m of r.meetings)
              if (m.weekday === weekday)
                sessions.push({
                  id: m.id,
                  day: date,
                  startMinute: m.start_minute,
                  endMinute: m.end_minute,
                  location: m.location,
                });
          }
          records.push({
            id: o.id,
            section: o.payload.section,
            unitName: o.unit_name,
            periodName: o.period.name,
            campusName: o.campus_name,
            tutors: o.tutors,
            canMark:
              day <= clock.school_day &&
              day >= first &&
              day <= last &&
              o.period.status === "open",
            attendanceNote:
              day > clock.school_day
                ? "Future attendance cannot be marked."
                : o.period.status !== "open"
                  ? "The academic period is not open."
                  : day < first || day > last
                    ? "The selected date is outside the teaching window."
                    : "Review the dated roster and record each student explicitly.",
            attendance: {
              eligible: eligible.length,
              marked,
              unmarked: eligible.length - marked,
              ...tallies,
            },
            assessment: {
              planItems: r.plan.length,
              dueItems: due.length,
              currentStudents: current.length,
              missingMarks: missing,
              published: r.published,
            },
            sessions,
          });
        }
        const result = {
          checkedAt: clock.checked_at,
          schoolDay: clock.school_day,
          day,
          configure: who.role !== "tutor",
          records,
          next: rows.length > 25 ? rows[24].id : null,
        };
        if (Buffer.byteLength(JSON.stringify(result)) > 1048576)
          fail(413, "TEACHING_CONTEXT_LIMIT");
        return result;
      });
    },
  };
}

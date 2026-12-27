import { authorizeWebRoles } from "./web-context.js";
import { admissionDay } from "./domain/admissions.js";
import { courseGrade } from "./domain/courses.js";
import { FEE_BALANCES } from "./fees.js";

// The admin dashboard and Reports: live figures from admissions, cohorts, classroom, fees and
// graduation. Money is shown only to roles that can read Finance.
const STAFF = ["super_admin", "registrar", "accountant", "reception", "academic_admin", "auditor"],
  MONEY = ["super_admin", "accountant", "auditor"],
  REPORTERS = ["super_admin", "auditor"];
const today = `(now() AT TIME ZONE 'Africa/Nairobi')::date`;
const studentName = `concat_ws(' ',r.payload->>'firstName',r.payload->>'lastName')`;
// Events shown in Recent activity, with the student or applicant they concern.
const ACTIVITY = [
  "student.admitted",
  "student.graduated",
  "student.graduation_revoked",
  "fee.payment_recorded",
  "fee.payment_cancelled",
  "application.acknowledged",
  "application.admitted",
  "application.rejected",
  "course.results-recorded",
];

async function rows(c, sql, args) {
  return (await c.query(sql, args)).rows;
}
async function one(c, sql, args) {
  return (await c.query(sql, args)).rows[0];
}
// Monthly fee receipts for the last `months` months, oldest first, with empty months included.
async function collections(c, s, months) {
  return rows(
    c,
    `SELECT to_char(m,'YYYY-MM') AS month,COALESCE(sum(t.amount_minor),0)::text AS "amountMinor",count(t.id)::int AS payments
     FROM generate_series(date_trunc('month',${today}) - ($2::int-1)*interval '1 month',date_trunc('month',${today}),interval '1 month') m
     LEFT JOIN transactions t ON t.school_id=$1 AND t.direction='in' AND t.category='fee' AND t.status='completed'
       AND t.occurred_on>=m::date AND t.occurred_on<(m+interval '1 month')::date
     GROUP BY m ORDER BY m`,
    [s, months],
  );
}
// Each cohort's attendance: lessons taught, marks recorded and the share present or late.
async function cohortAttendance(c, s, since) {
  return rows(
    c,
    `SELECT z.id,z.name,z.status,co.payload->>'name' AS "courseName",co.payload->>'color' AS "courseColor",
       count(DISTINCT l.id) FILTER (WHERE l.status='taught')::int AS taught,
       count(DISTINCT l.id) FILTER (WHERE l.status='planned' AND l.lesson_date<${today})::int AS "missingRegister",
       count(a.*)::int AS recorded,count(a.*) FILTER (WHERE a.status IN ('present','late'))::int AS attended,
       count(a.*) FILTER (WHERE a.status='absent')::int AS absent
     FROM cohorts z JOIN courses co ON co.school_id=z.school_id AND co.id=z.course_id
     LEFT JOIN cohort_lessons l ON l.school_id=z.school_id AND l.cohort_id=z.id AND l.lesson_date>=$2::date
     LEFT JOIN lesson_attendance a ON a.school_id=l.school_id AND a.lesson_id=l.id
     WHERE z.school_id=$1 GROUP BY z.school_id,z.id,co.payload ORDER BY z.status,lower(z.name)`,
    [s, since],
  );
}
// Students whose attendance since `since` is under 75% over at least three marked lessons.
async function lowAttendance(c, s, since, limit) {
  return rows(
    c,
    `SELECT a.student_id AS id,${studentName} AS name,r.payload->>'admissionNumber' AS "admissionNumber",z.name AS cohort,
       count(*)::int AS recorded,count(*) FILTER (WHERE a.status IN ('present','late'))::int AS attended
     FROM lesson_attendance a JOIN cohort_lessons l ON l.school_id=a.school_id AND l.id=a.lesson_id
     JOIN cohorts z ON z.school_id=l.school_id AND z.id=l.cohort_id
     JOIN sync_records r ON r.school_id=a.school_id AND r.entity_type='student' AND r.entity_id=a.student_id
     JOIN cohort_members m ON m.school_id=a.school_id AND m.cohort_id=z.id AND m.student_id=a.student_id AND m.left_at IS NULL
     WHERE a.school_id=$1 AND l.lesson_date>=$2::date
     GROUP BY a.student_id,r.payload,z.name
     HAVING count(*)>=3 AND count(*) FILTER (WHERE a.status IN ('present','late'))*100 < count(*)*75
     ORDER BY count(*) FILTER (WHERE a.status IN ('present','late'))::float/count(*),lower(${studentName}) LIMIT $3`,
    [s, since, limit],
  );
}

export function createInsightService(pool, { withSchool }) {
  const within = (token, s, context, roles, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        const role = await authorizeWebRoles(c, token, s, user.user_id, m, context, roles);
        // A staff member may hold several admin roles; money shows if any of them reads Finance.
        const held = context.legacy
          ? ["super_admin"]
          : (await rows(c, "SELECT role FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='admin'", [s, user.user_id])).map(
              (x) => x.role,
            );
        return work(c, { role, money: held.some((x) => MONEY.includes(x)) });
      },
      true,
    );
  return {
    adminDashboard(token, s, context) {
      return within(token, s, context, STAFF, async (c, { money }) => {
        const day = admissionDay(),
          month = day.slice(0, 7) + "-01",
          since = new Date(Date.parse(day + "T00:00:00Z") - 30 * 86400000).toISOString().slice(0, 10);
        const counts = await one(
          c,
          `SELECT
            (SELECT count(*) FROM sync_records WHERE school_id=$1 AND entity_type='student' AND NOT deleted AND COALESCE((payload->>'active')::boolean,true))::int AS students,
            (SELECT count(*) FROM student_admissions WHERE school_id=$1 AND (created_at AT TIME ZONE 'Africa/Nairobi')::date>=$2::date)::int AS "admittedThisMonth",
            (SELECT count(*) FROM student_applications WHERE school_id=$1 AND status='new')::int AS "newApplications",
            (SELECT count(*) FROM student_applications WHERE school_id=$1 AND status='acknowledged')::int AS "acknowledgedApplications",
            (SELECT count(*) FROM courses WHERE school_id=$1 AND status='active')::int AS courses,
            (SELECT count(*) FROM cohorts WHERE school_id=$1 AND status='active')::int AS cohorts,
            (SELECT count(*) FROM graduations WHERE school_id=$1 AND status='graduated' AND extract(year FROM graduated_on)=extract(year FROM $3::date))::int AS "graduatesThisYear",
            (SELECT count(*) FROM graduations WHERE school_id=$1 AND status='graduated')::int AS graduates`,
          [s, month, day],
        );
        const attendance = await one(
          c,
          `SELECT count(*)::int AS recorded,count(*) FILTER (WHERE a.status IN ('present','late'))::int AS attended,
             count(*) FILTER (WHERE l.lesson_date=$2::date)::int AS "todayRecorded",
             count(*) FILTER (WHERE l.lesson_date=$2::date AND a.status IN ('present','late'))::int AS "todayAttended"
           FROM lesson_attendance a JOIN cohort_lessons l ON l.school_id=a.school_id AND l.id=a.lesson_id
           WHERE a.school_id=$1 AND l.lesson_date>=$3::date`,
          [s, day, since],
        );
        const classes = await rows(
          c,
          `SELECT l.id,l.start_time::text AS "startTime",l.end_time::text AS "endTime",l.topic,l.status,l.attendance_taken_at IS NOT NULL AS registered,
             z.name AS cohort,co.payload->>'name' AS course,co.payload->>'color' AS "courseColor",
             NULLIF(concat_ws(' ',e.first_name,e.last_name),'') AS tutor
           FROM cohort_lessons l JOIN cohorts z ON z.school_id=l.school_id AND z.id=l.cohort_id
           JOIN courses co ON co.school_id=z.school_id AND co.id=z.course_id
           LEFT JOIN employees e ON e.school_id=z.school_id AND e.id=z.tutor_employee_id
           WHERE l.school_id=$1 AND l.lesson_date=$2::date AND l.status<>'cancelled' ORDER BY l.start_time,lower(z.name) LIMIT 20`,
          [s, day],
        );
        const enrolment = await rows(
          c,
          `SELECT co.id,co.payload->>'name' AS name,co.payload->>'color' AS color,
             (SELECT count(*) FROM course_enrollments e WHERE e.school_id=co.school_id AND e.course_id=co.id AND e.status='active')::int AS students,
             (SELECT sum(z.capacity) FROM cohorts z WHERE z.school_id=co.school_id AND z.course_id=co.id AND z.status='active')::int AS capacity
           FROM courses co WHERE co.school_id=$1 AND co.status='active' ORDER BY 4 DESC,lower(co.payload->>'name') LIMIT 8`,
          [s],
        );
        const atRisk = await lowAttendance(c, s, since, 5);
        const activity = await rows(
          c,
          `SELECT ev.sequence::text,ev.event,ev.created_at AS "createdAt",ev.details,NULLIF(u.name,'') AS actor,
             COALESCE(NULLIF(concat_ws(' ',r.payload->>'firstName',r.payload->>'lastName'),''),
               NULLIF(concat_ws(' ',ap.payload->>'firstName',ap.payload->>'lastName'),'')) AS subject
           FROM audit_events ev LEFT JOIN users u ON u.id=ev.actor_id
           LEFT JOIN sync_records r ON r.school_id=ev.school_id AND r.entity_type='student' AND r.entity_id=ev.entity_id
           LEFT JOIN student_applications ap ON ap.school_id=ev.school_id AND ap.id=ev.entity_id
           WHERE ev.school_id=$1 AND ev.event=ANY($2::text[]) AND ($3::boolean OR ev.event NOT LIKE 'fee.%')
           ORDER BY ev.sequence DESC LIMIT 8`,
          [s, ACTIVITY, money],
        );
        // Course results recorded on an enrolment name the student through the enrolment.
        for (const a of activity)
          if (!a.subject && a.event === "course.results-recorded" && a.details?.studentId) {
            const r = await one(c, `SELECT ${studentName} AS name FROM sync_records r WHERE r.school_id=$1 AND r.entity_type='student' AND r.entity_id=$2`, [
              s,
              a.details.studentId,
            ]);
            a.subject = r?.name ?? null;
          }
        let fees = null;
        if (money) {
          const totals = await one(
            c,
            `WITH ${FEE_BALANCES} SELECT COALESCE(sum("feeMinor"::bigint),0)::text AS "feeMinor",COALESCE(sum("paidMinor"::bigint),0)::text AS "paidMinor",
               COALESCE(sum("balanceMinor"::bigint),0)::text AS "balanceMinor",count(*) FILTER (WHERE "balanceMinor"::bigint>0)::int AS owing FROM rows_`,
            [s],
          );
          const months = await collections(c, s, 6);
          fees = { ...totals, monthMinor: months.at(-1)?.amountMinor ?? "0", months };
        }
        return {
          today: day,
          counts,
          attendance,
          classes,
          enrolment,
          atRisk,
          activity: activity.map(({ details, ...a }) => ({
            ...a,
            amountMinor: money && details?.amountMinor ? String(details.amountMinor) : null,
            number: details?.receiptNumber ?? details?.certificateNumber ?? details?.admissionNumber ?? null,
          })),
          fees,
        };
      });
    },
    reports(token, s, context) {
      return within(token, s, context, REPORTERS, async (c) => {
        const day = admissionDay(),
          since = new Date(Date.parse(day + "T00:00:00Z") - 90 * 86400000).toISOString().slice(0, 10);
        const balances = await rows(c, `WITH ${FEE_BALANCES} SELECT * FROM rows_ ORDER BY "balanceMinor"::bigint DESC,lower(name)`, [s]);
        const byCourse = new Map();
        for (const b of balances) {
          const k = b.course ?? "—";
          const x = byCourse.get(k) ?? { course: k, students: 0, owing: 0, feeMinor: 0n, paidMinor: 0n, balanceMinor: 0n };
          x.students++;
          if (BigInt(b.balanceMinor) > 0n) x.owing++;
          x.feeMinor += BigInt(b.feeMinor);
          x.paidMinor += BigInt(b.paidMinor);
          x.balanceMinor += BigInt(b.balanceMinor);
          byCourse.set(k, x);
        }
        const methods = await rows(
          c,
          `SELECT COALESCE(NULLIF(payment_method,''),'Other') AS method,count(*)::int AS payments,sum(amount_minor)::text AS "amountMinor"
           FROM transactions WHERE school_id=$1 AND direction='in' AND category='fee' AND status='completed' AND occurred_on>=$2::date
           GROUP BY 1 ORDER BY sum(amount_minor) DESC`,
          [s, new Date(Date.parse(day + "T00:00:00Z") - 365 * 86400000).toISOString().slice(0, 10)],
        );
        // Results per cohort against its course's exam scheme.
        const cohorts = await rows(
          c,
          `SELECT z.id,z.name,z.status,co.payload->>'name' AS "courseName",co.payload->'exams' AS exams,
             COALESCE(json_agg(json_build_object('studentId',m.student_id,
               'results',COALESCE((SELECT jsonb_object_agg(x.exam_id,x.score) FROM course_results x WHERE x.school_id=e.school_id AND x.enrollment_id=e.id),'{}')))
               FILTER (WHERE m.student_id IS NOT NULL),'[]') AS students
           FROM cohorts z JOIN courses co ON co.school_id=z.school_id AND co.id=z.course_id
           LEFT JOIN cohort_members m ON m.school_id=z.school_id AND m.cohort_id=z.id AND m.left_at IS NULL
           LEFT JOIN course_enrollments e ON e.school_id=m.school_id AND e.course_id=m.course_id AND e.student_id=m.student_id AND e.status='active'
           WHERE z.school_id=$1 GROUP BY z.school_id,z.id,co.payload ORDER BY z.status,lower(z.name)`,
          [s],
        );
        const results = cohorts.map((z) => {
          const exams = z.exams ?? [];
          const grades = z.students.map((st) => courseGrade(exams, Object.fromEntries(Object.entries(st.results).map(([k, x]) => [k, Number(x)]))));
          const finals = grades.filter((g) => g.complete).map((g) => g.finalScore);
          const avg = (xs) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
          return {
            id: z.id,
            name: z.name,
            status: z.status,
            courseName: z.courseName,
            students: z.students.length,
            complete: finals.length,
            average: avg(finals),
            lowest: finals.length ? Math.min(...finals) : null,
            highest: finals.length ? Math.max(...finals) : null,
            below50: finals.filter((x) => x < 50).length,
            exams: exams.map((ex) => {
              const scores = z.students.map((st) => st.results[ex.id]).filter((x) => x !== undefined && x !== null).map(Number);
              return { name: ex.name, weight: ex.weight, recorded: scores.length, average: avg(scores) };
            }),
          };
        });
        const admissions = await rows(
          c,
          `SELECT to_char(m,'YYYY-MM') AS month,
             (SELECT count(*) FROM student_applications a WHERE a.school_id=$1 AND a.created_at>=m AND a.created_at<m+interval '1 month')::int AS applications,
             (SELECT count(*) FROM student_admissions a WHERE a.school_id=$1 AND a.created_at>=m AND a.created_at<m+interval '1 month')::int AS admitted,
             (SELECT count(*) FROM student_applications a WHERE a.school_id=$1 AND a.status='rejected' AND a.updated_at>=m AND a.updated_at<m+interval '1 month')::int AS rejected
           FROM generate_series(date_trunc('month',${today}) - interval '11 months',date_trunc('month',${today}),interval '1 month') m ORDER BY m`,
          [s],
        );
        const admissionsByCourse = await rows(
          c,
          `SELECT payload#>>'{course,name}' AS course,count(*)::int AS admitted,
             count(*) FILTER (WHERE created_at>=date_trunc('year',now()))::int AS "thisYear"
           FROM student_admissions WHERE school_id=$1 GROUP BY 1 ORDER BY 2 DESC`,
          [s],
        );
        const graduates = await rows(
          c,
          `SELECT payload->>'courseName' AS course,extract(year FROM graduated_on)::int AS year,count(*)::int AS graduates,round(avg(final_score),1)::float AS average
           FROM graduations WHERE school_id=$1 AND status='graduated' GROUP BY 1,2 ORDER BY 2 DESC,3 DESC`,
          [s],
        );
        return {
          generatedAt: new Date().toISOString(),
          today: day,
          fees: {
            byCourse: [...byCourse.values()].map((x) => ({ ...x, feeMinor: String(x.feeMinor), paidMinor: String(x.paidMinor), balanceMinor: String(x.balanceMinor) })),
            months: await collections(c, s, 12),
            methods,
            owing: balances.filter((b) => BigInt(b.balanceMinor) > 0n).slice(0, 500),
          },
          attendance: { since, cohorts: await cohortAttendance(c, s, since), low: await lowAttendance(c, s, since, 200) },
          results,
          admissions: { months: admissions, byCourse: admissionsByCourse },
          graduates,
        };
      });
    },
  };
}

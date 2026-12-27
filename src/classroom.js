import { createHash, randomUUID } from "node:crypto";
import { assertNotGraduated } from "./graduations.js";
import { cohortStudentUsers, cohortTutorUser, notifyUsers, studentUsers } from "./notifications.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { hashToken } from "./security.js";
import { WEB_CONTEXT } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { courseScores, courseGrade } from "./domain/courses.js";
import { cohortSelect, cohortFrom } from "./cohorts.js";
import {
  ATTENDANCE,
  lessonInput,
  timetableDates,
  quizInput,
  answersInput,
  autoMarks,
  manualMarks,
  fullyMarked,
  markTotal,
  studentQuestions,
  civilDate,
} from "./domain/classroom.js";

// The classroom is the tutor's and the student's side of a cohort: lessons, attendance,
// quizzes and grades. Tutors work only on cohorts they are assigned to; students see only their own.
const studentName = `concat_ws(' ',r.payload->>'firstName',r.payload->>'lastName')`;
const today = `(now() AT TIME ZONE 'Africa/Nairobi')::date`;
const lessonSelect = `l.id,l.cohort_id AS "cohortId",c.name AS "cohortName",co.payload->>'color' AS "courseColor",
 l.lesson_date::text AS "lessonDate",to_char(l.start_time,'HH24:MI') AS "startTime",to_char(l.end_time,'HH24:MI') AS "endTime",
 l.topic,l.notes,l.status,l.attendance_taken_at AS "attendanceTakenAt",l.version`;
const lessonFrom = `cohort_lessons l JOIN cohorts c ON c.school_id=l.school_id AND c.id=l.cohort_id
 JOIN courses co ON co.school_id=c.school_id AND co.id=c.course_id`;
const quizSelect = `z.id,z.cohort_id AS "cohortId",c.name AS "cohortName",co.payload->>'color' AS "courseColor",z.title,z.instructions,
 z.total_points AS "totalPoints",jsonb_array_length(z.questions)::int AS "questionCount",z.opens_at AS "opensAt",z.due_at AS "dueAt",
 z.time_limit_minutes AS "timeLimitMinutes",z.status,z.results_released AS "resultsReleased",z.version,z.created_at AS "createdAt",
 (z.status='published' AND (z.opens_at IS NULL OR z.opens_at<=now()) AND (z.due_at IS NULL OR z.due_at>now())) AS "isOpen"`;
const quizFrom = `cohort_quizzes z JOIN cohorts c ON c.school_id=z.school_id AND c.id=z.cohort_id
 JOIN courses co ON co.school_id=c.school_id AND co.id=c.course_id`;
const quizCounts = `(SELECT count(*) FROM quiz_submissions q WHERE q.school_id=z.school_id AND q.quiz_id=z.id)::int AS submissions,
 (SELECT count(*) FROM quiz_submissions q WHERE q.school_id=z.school_id AND q.quiz_id=z.id AND q.status='submitted')::int AS "toMark",
 (SELECT count(*) FROM cohort_members m WHERE m.school_id=z.school_id AND m.cohort_id=z.cohort_id AND m.left_at IS NULL)::int AS students`;
const percent = (score, total) => (score == null ? null : Math.round((Number(score) * 10000) / total) / 100);

// How long after a timed quiz ends its answers are still accepted, for slow connections.
const SUBMIT_GRACE_MS = 2 * 60 * 1000;

export function createClassroomService(pool, { withSchool }) {
  const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
  // Tutors are known by their employee record; students by the student record their login is scoped to.
  const within = (token, s, context, workspace, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user) => {
        if (!context?.[WEB_CONTEXT] || context.legacy || context.workspace !== workspace) fail(403, "FORBIDDEN");
        if (!(await one(c, "SELECT 1 FROM browser_sessions WHERE token_hash=$1", [hashToken(token)]))) fail(401, "UNAUTHORIZED");
        const a = await one(c, "SELECT role,scope_ids FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace=$3 FOR SHARE", [
          s,
          user.user_id,
          workspace,
        ]);
        if (!a || a.role !== workspace) fail(403, "WORKSPACE_FORBIDDEN");
        const who = { userId: user.user_id, name: user.name };
        if (workspace === "tutor")
          who.employeeId =
            (await one(c, "SELECT id FROM employees WHERE school_id=$1 AND user_id=$2 AND status<>'ended'", [s, user.user_id]))?.id ?? null;
        else {
          if (a.scope_ids.length !== 1) fail(403, "FORBIDDEN");
          who.studentId = a.scope_ids[0];
        }
        return work(c, who);
      },
      true,
    );

  // ---- Shared reads ----
  async function ownCohort(c, s, who, id, { active = false, lock = false } = {}) {
    v.uuid(id);
    const row = await one(
      c,
      `SELECT ${cohortSelect},co.payload->'exams' AS exams,co.status AS "courseStatus" FROM ${cohortFrom}
       WHERE c.school_id=$1 AND c.id=$2 AND c.tutor_employee_id=$3${lock ? " FOR UPDATE OF c" : ""}`,
      [s, id, who.employeeId],
    );
    if (!row) fail(404, "COHORT_NOT_FOUND");
    if (active && row.status !== "active") fail(409, "COHORT_ARCHIVED");
    return row;
  }
  const members = async (c, s, cohortId) =>
    (
      await c.query(
        `SELECT m.student_id AS id,${studentName} AS name,r.payload->>'admissionNumber' AS "admissionNumber",m.joined_at AS "joinedAt"
         FROM cohort_members m JOIN sync_records r ON r.school_id=m.school_id AND r.entity_type='student' AND r.entity_id=m.student_id
         WHERE m.school_id=$1 AND m.cohort_id=$2 AND m.left_at IS NULL ORDER BY lower(r.payload->>'firstName'),lower(r.payload->>'lastName')`,
        [s, cohortId],
      )
    ).rows;
  // Each student's results against the course's exam scheme, with the weighted grade.
  async function gradeRows(c, s, courseId, exams, studentIds) {
    const rows = (
      await c.query(
        `SELECT e.id AS "enrollmentId",e.student_id AS "studentId",
          COALESCE((SELECT jsonb_object_agg(x.exam_id,x.score) FROM course_results x WHERE x.school_id=e.school_id AND x.enrollment_id=e.id),'{}') AS results,
          EXISTS(SELECT 1 FROM graduations g WHERE g.school_id=e.school_id AND g.enrollment_id=e.id AND g.status='graduated') AS graduated
         FROM course_enrollments e WHERE e.school_id=$1 AND e.course_id=$2 AND e.status='active' AND e.student_id=ANY($3::uuid[])`,
        [s, courseId, studentIds],
      )
    ).rows;
    return new Map(
      rows.map((r) => {
        const results = Object.fromEntries(Object.entries(r.results).map(([k, x]) => [k, Number(x)]));
        return [r.studentId, { enrollmentId: r.enrollmentId, results, grade: courseGrade(exams, results), graduated: r.graduated }];
      }),
    );
  }
  async function attendanceRates(c, s, cohortId) {
    const rows = (
      await c.query(
        `SELECT a.student_id AS id,count(*) FILTER (WHERE a.status IN ('present','late'))::int AS attended,count(*)::int AS recorded
         FROM lesson_attendance a JOIN cohort_lessons l ON l.school_id=a.school_id AND l.id=a.lesson_id
         WHERE a.school_id=$1 AND l.cohort_id=$2 GROUP BY a.student_id`,
        [s, cohortId],
      )
    ).rows;
    return new Map(rows.map((r) => [r.id, r]));
  }

  // ---- Commands (idempotent, like the other modules) ----
  function command(token, s, context, workspace, input, run) {
    v.fields(input, ["operationId", "action", "id", "version", "input"], ["operationId", "action", "input"]);
    v.uuid(input.operationId);
    const body = input.input;
    if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "INVALID_INPUT");
    const requestHash = createHash("sha256").update(JSON.stringify(canonicalAcademic(input))).digest("hex");
    return within(token, s, context, workspace, async (c, who) => {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,919))", [s]);
      const old = await one(c, "SELECT * FROM classroom_commands WHERE school_id=$1 AND operation_id=$2", [s, input.operationId]);
      if (old) {
        if (old.actor_id !== who.userId || old.request_hash !== requestHash) fail(409, "OPERATION_REUSED");
        return { ...old.response, replayed: true };
      }
      const { result, entityId } = await run(c, who, input.action, body, input);
      await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)", [
        s,
        who.userId,
        "classroom." + input.action,
        entityId ?? null,
        { action: input.action },
      ]);
      await c.query("INSERT INTO classroom_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)", [
        s,
        input.operationId,
        who.userId,
        requestHash,
        result,
      ]);
      return result;
    });
  }

  async function ownLesson(c, s, who, id) {
    v.uuid(id);
    const row = await one(c, `SELECT ${lessonSelect},c.status AS "cohortStatus" FROM ${lessonFrom} WHERE l.school_id=$1 AND l.id=$2 AND c.tutor_employee_id=$3 FOR UPDATE OF l`, [
      s,
      id,
      who.employeeId,
    ]);
    if (!row) fail(404, "LESSON_NOT_FOUND");
    return row;
  }
  async function ownQuiz(c, s, who, id, lock = false) {
    v.uuid(id);
    const row = await one(
      c,
      `SELECT ${quizSelect},z.questions,c.status AS "cohortStatus" FROM ${quizFrom} WHERE z.school_id=$1 AND z.id=$2 AND c.tutor_employee_id=$3${lock ? " FOR UPDATE OF z" : ""}`,
      [s, id, who.employeeId],
    );
    if (!row) fail(404, "QUIZ_NOT_FOUND");
    return row;
  }
  const stale = (row, input, code) => {
    if (input.version !== row.version) fail(409, code);
  };
  const submissionCount = async (c, s, quizId) =>
    (await one(c, "SELECT count(*)::int AS n FROM quiz_submissions WHERE school_id=$1 AND quiz_id=$2", [s, quizId])).n;

  async function tutorCommand(c, s, who, action, body, input) {
    if (action === "lesson.create") {
      v.fields(body, ["cohortId", "lessonDate", "startTime", "endTime", "topic", "notes", "status"], ["cohortId", "lessonDate", "startTime", "endTime"]);
      const { cohortId, ...rest } = body;
      const cohort = await ownCohort(c, s, who, cohortId, { active: true });
      const d = lessonInput(rest),
        id = randomUUID();
      await c.query(
        "INSERT INTO cohort_lessons(school_id,id,cohort_id,lesson_date,start_time,end_time,topic,notes,status,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [s, id, cohort.id, d.lessonDate, d.startTime, d.endTime, d.topic, d.notes, d.status, who.userId],
      );
      if (d.status === "planned")
        await notifyUsers(c, s, await cohortStudentUsers(c, s, cohort.id), {
          kind: "lesson.scheduled",
          title: `New lesson: ${d.topic || cohort.name}`,
          body: `${d.lessonDate}, ${d.startTime.slice(0, 5)}–${d.endTime.slice(0, 5)}`,
          page: "My classes",
        });
      return { result: { id }, entityId: id };
    }
    if (action === "lesson.fill") {
      v.fields(body, ["cohortId", "from", "weeks"]);
      const cohort = await ownCohort(c, s, who, body.cohortId, { active: true, lock: true });
      const dates = timetableDates(cohort.schedule, body.from, body.weeks, cohort);
      const taken = new Set(
        (
          await c.query("SELECT lesson_date::text AS d FROM cohort_lessons WHERE school_id=$1 AND cohort_id=$2 AND lesson_date=ANY($3::date[])", [
            s,
            cohort.id,
            dates,
          ])
        ).rows.map((r) => r.d),
      );
      const fresh = dates.filter((d) => !taken.has(d));
      for (const d of fresh)
        await c.query(
          "INSERT INTO cohort_lessons(school_id,id,cohort_id,lesson_date,start_time,end_time,created_by) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [s, randomUUID(), cohort.id, d, cohort.schedule.startTime, cohort.schedule.endTime, who.userId],
        );
      // One notice for the whole batch, not one per lesson.
      if (fresh.length)
        await notifyUsers(c, s, await cohortStudentUsers(c, s, cohort.id), {
          kind: "lesson.scheduled",
          title: `${fresh.length} new lesson${fresh.length === 1 ? "" : "s"}: ${cohort.name}`,
          body: `From ${[...fresh].sort()[0]}`,
          page: "My classes",
        });
      return { result: { created: fresh.length, skipped: dates.length - fresh.length }, entityId: cohort.id };
    }
    if (action === "lesson.update" || action === "lesson.delete") {
      const lesson = await ownLesson(c, s, who, input.id);
      stale(lesson, input, "STALE_LESSON");
      if (lesson.cohortStatus !== "active") fail(409, "COHORT_ARCHIVED");
      if (action === "lesson.delete") {
        v.fields(body, []);
        if (lesson.attendanceTakenAt) fail(409, "LESSON_HAS_ATTENDANCE");
        await c.query("DELETE FROM cohort_lessons WHERE school_id=$1 AND id=$2", [s, lesson.id]);
        return { result: { deleted: true }, entityId: lesson.id };
      }
      const d = lessonInput(body);
      await c.query(
        "UPDATE cohort_lessons SET lesson_date=$3,start_time=$4,end_time=$5,topic=$6,notes=$7,status=$8,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
        [s, lesson.id, d.lessonDate, d.startTime, d.endTime, d.topic, d.notes, d.status],
      );
      return { result: { id: lesson.id }, entityId: lesson.id };
    }
    if (action === "attendance.save") {
      v.fields(body, ["marks"]);
      const lesson = await ownLesson(c, s, who, input.id);
      stale(lesson, input, "STALE_LESSON");
      if (lesson.status === "cancelled") fail(409, "LESSON_CANCELLED");
      if ((await one(c, `SELECT $1::date>${today} AS future`, [lesson.lessonDate])).future) fail(409, "LESSON_IN_FUTURE");
      const marks = body.marks;
      if (!marks || typeof marks !== "object" || Array.isArray(marks) || !Object.keys(marks).length) fail(400, "CLASSROOM_INVALID_ATTENDANCE");
      const roster = new Set([
        ...(await members(c, s, lesson.cohortId)).map((m) => m.id),
        ...(await c.query("SELECT student_id FROM lesson_attendance WHERE school_id=$1 AND lesson_id=$2", [s, lesson.id])).rows.map((r) => r.student_id),
      ]);
      for (const [studentId, status] of Object.entries(marks)) {
        if (!roster.has(studentId)) fail(409, "CLASSROOM_NOT_IN_COHORT");
        if (!ATTENDANCE.includes(status)) fail(400, "CLASSROOM_INVALID_ATTENDANCE");
        await c.query(
          `INSERT INTO lesson_attendance(school_id,lesson_id,student_id,status,recorded_by) VALUES($1,$2,$3,$4,$5)
           ON CONFLICT(school_id,lesson_id,student_id) DO UPDATE SET status=$4,recorded_by=$5,recorded_at=now()`,
          [s, lesson.id, studentId, status, who.userId],
        );
      }
      await c.query(
        "UPDATE cohort_lessons SET status='taught',attendance_taken_at=now(),version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
        [s, lesson.id],
      );
      return { result: { recorded: Object.keys(marks).length }, entityId: lesson.id };
    }
    if (action === "quiz.create") {
      const { cohortId, ...rest } = body;
      const cohort = await ownCohort(c, s, who, cohortId, { active: true });
      const d = quizInput(rest),
        id = randomUUID();
      await c.query(
        "INSERT INTO cohort_quizzes(school_id,id,cohort_id,title,instructions,questions,total_points,opens_at,due_at,time_limit_minutes,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
        [s, id, cohort.id, d.title, d.instructions, JSON.stringify(d.questions), d.totalPoints, d.opensAt, d.dueAt, d.timeLimitMinutes, who.userId],
      );
      return { result: { id }, entityId: id };
    }
    if (action.startsWith("quiz.")) {
      const quiz = await ownQuiz(c, s, who, input.id, true);
      stale(quiz, input, "STALE_QUIZ");
      if (quiz.cohortStatus !== "active") fail(409, "COHORT_ARCHIVED");
      const set = (sql, args = []) =>
        c.query(`UPDATE cohort_quizzes SET ${sql},version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2`, [s, quiz.id, ...args]);
      if (action === "quiz.update") {
        // Questions are fixed once a student has answered them.
        if (await submissionCount(c, s, quiz.id)) fail(409, "QUIZ_HAS_SUBMISSIONS");
        const d = quizInput(body);
        await set("title=$3,instructions=$4,questions=$5,total_points=$6,opens_at=$7,due_at=$8,time_limit_minutes=$9", [
          d.title,
          d.instructions,
          JSON.stringify(d.questions),
          d.totalPoints,
          d.opensAt,
          d.dueAt,
          d.timeLimitMinutes,
        ]);
      } else if (action === "quiz.publish" || action === "quiz.close") {
        v.fields(body, []);
        const next = action === "quiz.publish" ? "published" : "closed";
        if (quiz.status === next) fail(409, "QUIZ_UNCHANGED");
        await set("status=$3", [next]);
        if (next === "published" && quiz.status === "draft")
          await notifyUsers(c, s, await cohortStudentUsers(c, s, quiz.cohortId), {
            kind: "quiz.published",
            title: `New quiz: ${quiz.title}`,
            body: `${quiz.cohortName} · ${quiz.questionCount} question${quiz.questionCount === 1 ? "" : "s"}${quiz.dueAt ? " · due " + new Date(quiz.dueAt).toLocaleString("en-KE", { timeZone: "Africa/Nairobi", dateStyle: "medium", timeStyle: "short" }) : ""}`,
            page: "Quizzes",
          });
      } else if (action === "quiz.release") {
        v.fields(body, ["released"]);
        if (typeof body.released !== "boolean") fail(400, "INVALID_INPUT");
        await set("results_released=$3", [body.released]);
        if (body.released && !quiz.resultsReleased) {
          const done = (await c.query("SELECT student_id FROM quiz_submissions WHERE school_id=$1 AND quiz_id=$2 AND status='marked'", [s, quiz.id])).rows.map((r) => r.student_id);
          await notifyUsers(c, s, await studentUsers(c, s, done), { kind: "quiz.released", title: `Results out: ${quiz.title}`, body: "Your score and feedback are ready.", page: "Quizzes" });
        }
      } else if (action === "quiz.delete") {
        v.fields(body, []);
        if (await submissionCount(c, s, quiz.id)) fail(409, "QUIZ_HAS_SUBMISSIONS");
        await c.query("DELETE FROM cohort_quizzes WHERE school_id=$1 AND id=$2", [s, quiz.id]);
        return { result: { deleted: true }, entityId: quiz.id };
      } else fail(400, "INVALID_INPUT");
      return { result: { id: quiz.id }, entityId: quiz.id };
    }
    if (action === "submission.mark") {
      v.fields(body, ["marks", "feedback"], ["marks"]);
      v.uuid(input.id);
      const sub = await one(
        c,
        `SELECT q.id,q.quiz_id,q.answers,q.marks,q.version FROM quiz_submissions q JOIN cohort_quizzes z ON z.school_id=q.school_id AND z.id=q.quiz_id
         JOIN cohorts c ON c.school_id=z.school_id AND c.id=z.cohort_id WHERE q.school_id=$1 AND q.id=$2 AND c.tutor_employee_id=$3 FOR UPDATE OF q`,
        [s, input.id, who.employeeId],
      );
      if (!sub) fail(404, "SUBMISSION_NOT_FOUND");
      stale(sub, input, "STALE_SUBMISSION");
      const quiz = await ownQuiz(c, s, who, sub.quiz_id);
      const feedback = typeof body.feedback === "string" ? body.feedback.trim() : "";
      if (feedback.length > 2000) fail(400, "CLASSROOM_INVALID_FEEDBACK");
      const marks = { ...sub.marks, ...manualMarks(quiz.questions, body.marks), ...autoMarks(quiz.questions, sub.answers) };
      const done = fullyMarked(quiz.questions, marks);
      await c.query(
        "UPDATE quiz_submissions SET marks=$3,feedback=$4,status=$5,score=$6,marked_by=$7,marked_at=now(),version=version+1 WHERE school_id=$1 AND id=$2",
        [s, sub.id, marks, feedback, done ? "marked" : "submitted", done ? markTotal(quiz.questions, marks) : null, who.userId],
      );
      return { result: { id: sub.id, marked: done }, entityId: sub.id };
    }
    if (action === "grades.save") {
      v.fields(body, ["cohortId", "rows"]);
      const cohort = await ownCohort(c, s, who, body.cohortId, { active: true });
      if (cohort.courseStatus !== "active") fail(409, "COURSE_ARCHIVED");
      if (!Array.isArray(body.rows) || !body.rows.length || body.rows.length > 500) fail(400, "INVALID_INPUT");
      const current = new Set((await members(c, s, cohort.id)).map((m) => m.id));
      const grades = await gradeRows(c, s, cohort.courseId, cohort.exams, [...current]);
      for (const row of body.rows) {
        v.fields(row, ["studentId", "scores"]);
        if (!current.has(row.studentId)) fail(409, "CLASSROOM_NOT_IN_COHORT");
        const enrollment = grades.get(row.studentId);
        if (!enrollment) fail(409, "COURSE_ENROLLMENT_INACTIVE");
        await assertNotGraduated(c, s, enrollment.enrollmentId);
        for (const [examId, score] of Object.entries(courseScores(cohort.exams, row.scores)))
          await c.query(
            score === null
              ? "DELETE FROM course_results WHERE school_id=$1 AND enrollment_id=$2 AND exam_id=$3"
              : "INSERT INTO course_results(school_id,enrollment_id,exam_id,score,recorded_by) VALUES($1,$2,$3,$4,$5) ON CONFLICT(school_id,enrollment_id,exam_id) DO UPDATE SET score=$4,recorded_by=$5,recorded_at=now()",
            score === null ? [s, enrollment.enrollmentId, examId] : [s, enrollment.enrollmentId, examId, score, who.userId],
          );
        await c.query("UPDATE course_enrollments SET version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2", [s, enrollment.enrollmentId]);
      }
      return { result: { saved: body.rows.length }, entityId: cohort.id };
    }
    fail(400, "INVALID_INPUT");
  }

  // The student's current cohorts (one per course).
  const studentCohorts = async (c, s, studentId) =>
    (
      await c.query(
        `SELECT ${cohortSelect},co.payload->'exams' AS exams FROM ${cohortFrom}
         JOIN cohort_members m ON m.school_id=c.school_id AND m.cohort_id=c.id AND m.left_at IS NULL AND m.student_id=$2
         WHERE c.school_id=$1 ORDER BY lower(c.name)`,
        [s, studentId],
      )
    ).rows;
  // A timed quiz's clock for this student: when they started, and when it ends (the time
  // limit or the due date, whichever comes first). Null before Start, or for an untimed quiz.
  async function quizAttempt(c, s, who, quiz) {
    if (!quiz.timeLimitMinutes) return null;
    const a = await one(c, "SELECT started_at FROM quiz_attempts WHERE school_id=$1 AND quiz_id=$2 AND student_id=$3", [s, quiz.id, who.studentId]);
    if (!a) return null;
    let ends = a.started_at.getTime() + quiz.timeLimitMinutes * 60000;
    if (quiz.dueAt) ends = Math.min(ends, new Date(quiz.dueAt).getTime());
    return { startedAt: a.started_at.toISOString(), endsAt: new Date(ends).toISOString() };
  }

  async function studentQuiz(c, s, who, id, lock = false) {
    v.uuid(id);
    // A student sees a cohort's published quizzes while a member, and keeps seeing ones they submitted.
    const quiz = await one(
      c,
      `SELECT ${quizSelect},z.questions FROM ${quizFrom} WHERE z.school_id=$1 AND z.id=$2 AND z.status<>'draft' AND (
         EXISTS (SELECT 1 FROM cohort_members m WHERE m.school_id=z.school_id AND m.cohort_id=z.cohort_id AND m.student_id=$3 AND m.left_at IS NULL)
         OR EXISTS (SELECT 1 FROM quiz_submissions q WHERE q.school_id=z.school_id AND q.quiz_id=z.id AND q.student_id=$3))${lock ? " FOR SHARE OF z" : ""}`,
      [s, id, who.studentId],
    );
    if (!quiz) fail(404, "QUIZ_NOT_FOUND");
    return quiz;
  }

  return {
    // ---- Tutor ----
    classroom(token, s, context) {
      return within(token, s, context, "tutor", async (c, who) => {
        const cohorts = (
          await c.query(`SELECT ${cohortSelect} FROM ${cohortFrom} WHERE c.school_id=$1 AND c.tutor_employee_id=$2 ORDER BY c.status,lower(c.name)`, [
            s,
            who.employeeId,
          ])
        ).rows;
        const ids = cohorts.map((x) => x.id);
        const lessons = (
          await c.query(
            `SELECT ${lessonSelect} FROM ${lessonFrom} WHERE l.school_id=$1 AND l.cohort_id=ANY($2::uuid[]) AND c.status='active'
             AND ((l.lesson_date BETWEEN ${today} AND ${today}+6) OR (l.lesson_date<${today} AND l.status='planned'))
             ORDER BY l.lesson_date,l.start_time LIMIT 100`,
            [s, ids],
          )
        ).rows;
        const quizzes = (
          await c.query(`SELECT ${quizSelect},${quizCounts} FROM ${quizFrom} WHERE z.school_id=$1 AND z.cohort_id=ANY($2::uuid[]) AND c.status='active' ORDER BY z.created_at DESC LIMIT 100`, [
            s,
            ids,
          ])
        ).rows;
        const attendance = await one(
          c,
          `SELECT count(*) FILTER (WHERE a.status IN ('present','late'))::int AS attended,count(*)::int AS recorded
           FROM lesson_attendance a JOIN cohort_lessons l ON l.school_id=a.school_id AND l.id=a.lesson_id
           WHERE a.school_id=$1 AND l.cohort_id=ANY($2::uuid[]) AND l.lesson_date>${today}-30`,
          [s, ids],
        );
        const day = (await one(c, `SELECT ${today}::text AS d`, [])).d;
        return { tutor: { name: who.name, linked: Boolean(who.employeeId) }, today: day, cohorts, lessons, quizzes, attendance };
      });
    },
    classroomCohort(token, s, context, id) {
      return within(token, s, context, "tutor", async (c, who) => {
        const cohort = await ownCohort(c, s, who, id);
        const roster = await members(c, s, cohort.id);
        const rates = await attendanceRates(c, s, cohort.id);
        const grades = await gradeRows(c, s, cohort.courseId, cohort.exams, roster.map((m) => m.id));
        const quizAverages = new Map(
          (
            await c.query(
              `SELECT q.student_id AS id,round(avg(q.score*100/z.total_points),2)::float AS average FROM quiz_submissions q
               JOIN cohort_quizzes z ON z.school_id=q.school_id AND z.id=q.quiz_id WHERE q.school_id=$1 AND z.cohort_id=$2 AND q.status='marked' GROUP BY q.student_id`,
              [s, cohort.id],
            )
          ).rows.map((r) => [r.id, r.average]),
        );
        const { exams, ...rest } = cohort;
        return {
          cohort: rest,
          exams,
          students: roster.map((m) => ({
            ...m,
            attendance: rates.get(m.id) ?? { attended: 0, recorded: 0 },
            quizAverage: quizAverages.get(m.id) ?? null,
            grade: grades.get(m.id) ?? null,
          })),
        };
      });
    },
    classroomLessons(token, s, context, query = {}) {
      const from = civilDate(String(query.from ?? "")),
        to = civilDate(String(query.to ?? "")),
        cohortId = query.cohortId ? v.uuid(query.cohortId) : null;
      if (to < from || (new Date(to) - new Date(from)) / 86400000 > 120) fail(400, "INVALID_INPUT");
      return within(token, s, context, "tutor", async (c, who) => ({
        lessons: (
          await c.query(
            `SELECT ${lessonSelect},(SELECT count(*) FROM lesson_attendance a WHERE a.school_id=l.school_id AND a.lesson_id=l.id AND a.status IN ('present','late'))::int AS attended,
              (SELECT count(*) FROM lesson_attendance a WHERE a.school_id=l.school_id AND a.lesson_id=l.id)::int AS recorded
             FROM ${lessonFrom} WHERE l.school_id=$1 AND c.tutor_employee_id=$2 AND l.lesson_date BETWEEN $3 AND $4 AND ($5::uuid IS NULL OR l.cohort_id=$5)
             ORDER BY l.lesson_date,l.start_time LIMIT 500`,
            [s, who.employeeId, from, to, cohortId],
          )
        ).rows,
        today: (await one(c, `SELECT ${today}::text AS d`, [])).d,
      }));
    },
    classroomLesson(token, s, context, id) {
      v.uuid(id);
      return within(token, s, context, "tutor", async (c, who) => {
        const lesson = await one(c, `SELECT ${lessonSelect},l.lesson_date>${today} AS future FROM ${lessonFrom} WHERE l.school_id=$1 AND l.id=$2 AND c.tutor_employee_id=$3`, [
          s,
          id,
          who.employeeId,
        ]);
        if (!lesson) fail(404, "LESSON_NOT_FOUND");
        const marks = new Map(
          (await c.query("SELECT student_id,status FROM lesson_attendance WHERE school_id=$1 AND lesson_id=$2", [s, id])).rows.map((r) => [r.student_id, r.status]),
        );
        const roster = await members(c, s, lesson.cohortId);
        // Students recorded here who have since left the cohort still show, so the record stays whole.
        const former = [...marks.keys()].filter((x) => !roster.some((m) => m.id === x));
        const others = former.length
          ? (
              await c.query(
                `SELECT r.entity_id AS id,${studentName} AS name,r.payload->>'admissionNumber' AS "admissionNumber" FROM sync_records r WHERE r.school_id=$1 AND r.entity_type='student' AND r.entity_id=ANY($2::uuid[])`,
                [s, former],
              )
            ).rows.map((m) => ({ ...m, former: true }))
          : [];
        return { lesson, students: [...roster, ...others].map((m) => ({ ...m, status: marks.get(m.id) ?? null })) };
      });
    },
    classroomQuiz(token, s, context, id) {
      return within(token, s, context, "tutor", async (c, who) => {
        const quiz = await ownQuiz(c, s, who, id);
        const subs = (
          await c.query(
            `SELECT q.id,q.student_id AS "studentId",${studentName} AS name,r.payload->>'admissionNumber' AS "admissionNumber",q.status,q.score::float AS score,q.submitted_at AS "submittedAt",a.started_at AS "startedAt",q.version
             FROM quiz_submissions q JOIN sync_records r ON r.school_id=q.school_id AND r.entity_type='student' AND r.entity_id=q.student_id
             LEFT JOIN quiz_attempts a ON a.school_id=q.school_id AND a.quiz_id=q.quiz_id AND a.student_id=q.student_id
             WHERE q.school_id=$1 AND q.quiz_id=$2 ORDER BY q.submitted_at`,
            [s, quiz.id],
          )
        ).rows;
        const waiting = (await members(c, s, quiz.cohortId)).filter((m) => !subs.some((x) => x.studentId === m.id));
        return { quiz, submissions: subs.map((x) => ({ ...x, percent: percent(x.score, quiz.totalPoints) })), waiting };
      });
    },
    classroomSubmission(token, s, context, id) {
      v.uuid(id);
      return within(token, s, context, "tutor", async (c, who) => {
        const sub = await one(
          c,
          `SELECT q.id,q.quiz_id AS "quizId",${studentName} AS name,q.answers,q.marks,q.feedback,q.status,q.score::float AS score,q.submitted_at AS "submittedAt",q.version
           FROM quiz_submissions q JOIN sync_records r ON r.school_id=q.school_id AND r.entity_type='student' AND r.entity_id=q.student_id
           JOIN cohort_quizzes z ON z.school_id=q.school_id AND z.id=q.quiz_id JOIN cohorts c ON c.school_id=z.school_id AND c.id=z.cohort_id
           WHERE q.school_id=$1 AND q.id=$2 AND c.tutor_employee_id=$3`,
          [s, id, who.employeeId],
        );
        if (!sub) fail(404, "SUBMISSION_NOT_FOUND");
        const quiz = await ownQuiz(c, s, who, sub.quizId);
        return { submission: sub, quiz };
      });
    },
    classroomCommand(token, s, context, input) {
      return command(token, s, context, "tutor", input, (c, who, action, body) => {
        if (!who.employeeId) fail(403, "TUTOR_NOT_LINKED");
        return tutorCommand(c, s, who, action, body, input);
      });
    },

    // ---- Student ----
    learning(token, s, context) {
      return within(token, s, context, "student", async (c, who) => {
        const student = await one(
          c,
          `SELECT ${studentName} AS name,r.payload->>'admissionNumber' AS "admissionNumber" FROM sync_records r WHERE r.school_id=$1 AND r.entity_type='student' AND r.entity_id=$2`,
          [s, who.studentId],
        );
        const cohorts = await studentCohorts(c, s, who.studentId);
        const ids = cohorts.map((x) => x.id);
        const lessons = (
          await c.query(
            `SELECT ${lessonSelect},a.status AS attendance FROM ${lessonFrom}
             LEFT JOIN lesson_attendance a ON a.school_id=l.school_id AND a.lesson_id=l.id AND a.student_id=$3
             WHERE l.school_id=$1 AND l.cohort_id=ANY($2::uuid[]) AND l.lesson_date BETWEEN ${today}-60 AND ${today}+30
             ORDER BY l.lesson_date,l.start_time LIMIT 300`,
            [s, ids, who.studentId],
          )
          // The lesson plan is the tutor's own; students see the topic and times.
        ).rows.map(({ notes, ...l }) => l);
        const attendance = await one(
          c,
          `SELECT count(*) FILTER (WHERE status IN ('present','late'))::int AS attended,count(*) FILTER (WHERE status='absent')::int AS absent,count(*)::int AS recorded
           FROM lesson_attendance WHERE school_id=$1 AND student_id=$2`,
          [s, who.studentId],
        );
        const quizzes = (
          await c.query(
            `SELECT ${quizSelect},q.status AS "submissionStatus",q.submitted_at AS "submittedAt",a.started_at AS "startedAt",
              CASE WHEN z.results_released AND q.status='marked' THEN q.score::float END AS score
             FROM ${quizFrom} LEFT JOIN quiz_submissions q ON q.school_id=z.school_id AND q.quiz_id=z.id AND q.student_id=$3
             LEFT JOIN quiz_attempts a ON a.school_id=z.school_id AND a.quiz_id=z.id AND a.student_id=$3
             WHERE z.school_id=$1 AND z.status<>'draft' AND (z.cohort_id=ANY($2::uuid[]) OR q.id IS NOT NULL)
             ORDER BY z.due_at NULLS LAST,z.created_at DESC LIMIT 200`,
            [s, ids, who.studentId],
          )
        ).rows.map((x) => ({ ...x, percent: percent(x.score, x.totalPoints) }));
        const results = [];
        for (const cohort of cohorts) {
          const grade = (await gradeRows(c, s, cohort.courseId, cohort.exams, [who.studentId])).get(who.studentId);
          results.push({
            courseId: cohort.courseId,
            courseName: cohort.courseName,
            courseColor: cohort.courseColor,
            exams: cohort.exams.map((e) => ({ ...e, score: grade?.results[e.id] ?? null })),
            grade: grade?.grade ?? courseGrade(cohort.exams, {}),
          });
        }
        const day = (await one(c, `SELECT ${today}::text AS d`, [])).d;
        return { student, today: day, cohorts: cohorts.map(({ exams, ...x }) => x), lessons, attendance, quizzes, results };
      });
    },
    learningQuiz(token, s, context, id) {
      return within(token, s, context, "student", async (c, who) => {
        const quiz = await studentQuiz(c, s, who, id);
        const sub = await one(
          c,
          `SELECT answers,marks,feedback,status,score::float AS score,submitted_at AS "submittedAt" FROM quiz_submissions WHERE school_id=$1 AND quiz_id=$2 AND student_id=$3`,
          [s, quiz.id, who.studentId],
        );
        // Marks, feedback and correct answers show only once the tutor releases results.
        const reveal = Boolean(quiz.resultsReleased && sub?.status === "marked");
        // A timed quiz's questions stay hidden until the student starts the clock.
        const attempt = await quizAttempt(c, s, who, quiz);
        const hidden = Boolean(quiz.timeLimitMinutes && !sub && !attempt);
        const { questions, ...rest } = quiz;
        return {
          quiz: { ...rest, questions: hidden ? [] : studentQuestions(questions, reveal) },
          attempt,
          submission: sub
            ? {
                answers: sub.answers,
                status: sub.status,
                submittedAt: sub.submittedAt,
                ...(reveal ? { marks: sub.marks, feedback: sub.feedback, score: sub.score, percent: percent(sub.score, quiz.totalPoints) } : {}),
              }
            : null,
        };
      });
    },
    learningCommand(token, s, context, input) {
      return command(token, s, context, "student", input, async (c, who, action, body) => {
        if (action !== "quiz.submit" && action !== "quiz.start") fail(400, "INVALID_INPUT");
        v.fields(body, action === "quiz.start" ? ["quizId"] : ["quizId", "answers"]);
        const quiz = await studentQuiz(c, s, who, body.quizId, true);
        const attempt = await quizAttempt(c, s, who, quiz);
        // Answers sent automatically as time runs out may arrive a little late; they still count.
        const inTime = Boolean(attempt && quiz.status === "published" && Date.now() <= Date.parse(attempt.endsAt) + SUBMIT_GRACE_MS);
        if (!quiz.isOpen && !inTime) fail(409, quiz.status === "closed" || (quiz.dueAt && new Date(quiz.dueAt) <= new Date()) ? "QUIZ_CLOSED" : "QUIZ_NOT_OPEN");
        if (await one(c, "SELECT 1 FROM quiz_submissions WHERE school_id=$1 AND quiz_id=$2 AND student_id=$3", [s, quiz.id, who.studentId]))
          fail(409, "QUIZ_ALREADY_SUBMITTED");
        if (action === "quiz.start") {
          if (!quiz.timeLimitMinutes) fail(400, "QUIZ_NOT_TIMED");
          // Starting again keeps the first start, so reopening the quiz never resets the clock.
          await c.query("INSERT INTO quiz_attempts(school_id,quiz_id,student_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", [s, quiz.id, who.studentId]);
          return { result: await quizAttempt(c, s, who, quiz), entityId: quiz.id };
        }
        if (quiz.timeLimitMinutes) {
          if (!attempt) fail(409, "QUIZ_NOT_STARTED");
          if (!inTime) fail(409, "QUIZ_TIME_UP");
        }
        const answers = answersInput(quiz.questions, body.answers);
        const marks = autoMarks(quiz.questions, answers),
          done = fullyMarked(quiz.questions, marks),
          id = randomUUID();
        await c.query(
          "INSERT INTO quiz_submissions(school_id,id,quiz_id,student_id,answers,marks,status,score) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
          [s, id, quiz.id, who.studentId, answers, marks, done ? "marked" : "submitted", done ? markTotal(quiz.questions, marks) : null],
        );
        if (!done)
          await notifyUsers(c, s, [await cohortTutorUser(c, s, quiz.cohortId)], {
            kind: "quiz.to-mark",
            title: `Answers to mark: ${quiz.title}`,
            body: `${who.name} submitted written answers.`,
            page: "Quizzes",
          });
        return { result: { id, status: done ? "marked" : "submitted" }, entityId: id };
      });
    },
  };
}

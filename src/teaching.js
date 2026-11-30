import { createHash } from "node:crypto";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { hashToken } from "./security.js";
import { WEB_CONTEXT, authorizeWebRoles } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { admissionDay } from "./domain/admissions.js";
import {
  teachingPlan,
  weightedResult,
  enrollmentOnDay,
} from "./domain/teaching.js";
import { assertOfferingSchedule } from "./teaching-schedule.js";
import {
  createTeachingOperations,
  teachingDate,
} from "./teaching-operations.js";
const dayOf = (date) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Nairobi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
export function createTeachingService(pool, { withSchool }) {
  const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
  const currentRevision = async (c, s) =>
    (
      await one(
        c,
        "SELECT COALESCE((SELECT revision::text FROM teaching_heads WHERE school_id=$1),'0')||':'||COALESCE((SELECT revision::text FROM academic_heads WHERE school_id=$1),'0')||':'||COALESCE((SELECT revision::text FROM registration_heads WHERE school_id=$1),'0') AS value",
        [s],
      )
    ).value;
  const within = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        let who = { userId: user.user_id, role: null, studentId: null };
        if (context?.workspace === "admin")
          who.role = await authorizeWebRoles(
            c,
            token,
            s,
            user.user_id,
            m,
            context,
            ["super_admin", "academic_admin"],
          );
        else {
          if (
            !context?.[WEB_CONTEXT] ||
            context.legacy ||
            !["tutor", "student"].includes(context.workspace)
          )
            fail(403, "FORBIDDEN");
          if (
            !(await one(
              c,
              "SELECT 1 FROM browser_sessions WHERE token_hash=$1",
              [hashToken(token)],
            ))
          )
            fail(401, "UNAUTHORIZED");
          const a = await one(
            c,
            "SELECT role,scope_ids FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace=$3 FOR SHARE",
            [s, user.user_id, context.workspace],
          );
          if (!a || a.role !== context.workspace)
            fail(403, "WORKSPACE_FORBIDDEN");
          who.role = a.role;
          if (a.role === "student") {
            if (a.scope_ids.length !== 1) fail(403, "FORBIDDEN");
            who.studentId = a.scope_ids[0];
          }
        }
        return work(c, who);
      },
      true,
    );
  const configure = (who) =>
    ["super_admin", "academic_admin"].includes(who.role);
  async function authorizedOffering(c, s, id, who) {
    v.uuid(id);
    const r = await one(
      c,
      "SELECT o.id,o.version,o.payload,u.payload->>'name' AS unit_name,p.payload AS period,campus.payload->>'name' AS campus_name FROM academic_entities o JOIN academic_entities u ON u.school_id=o.school_id AND u.id=(o.payload->>'unitId')::uuid JOIN academic_entities p ON p.school_id=o.school_id AND p.id=(o.payload->>'periodId')::uuid JOIN academic_entities campus ON campus.school_id=o.school_id AND campus.id=(o.payload->>'campusId')::uuid WHERE o.school_id=$1 AND o.id=$2 AND o.kind='offering'",
      [s, id],
    );
    if (!r) fail(404, "NOT_FOUND");
    if (
      who.role === "tutor" &&
      !(await one(
        c,
        "SELECT 1 FROM offering_tutors WHERE school_id=$1 AND offering_id=$2 AND user_id=$3 AND active",
        [s, id, who.userId],
      ))
    )
      fail(403, "FORBIDDEN");
    if (
      who.role === "student" &&
      !(await one(
        c,
        "SELECT 1 FROM course_registrations WHERE school_id=$1 AND offering_id=$2 AND student_id=$3",
        [s, id, who.studentId],
      ))
    )
      fail(403, "FORBIDDEN");
    return r;
  }
  async function roster(c, s, id) {
    const rows = (
      await c.query(
        "SELECT cr.*,p.status AS program_status,st.payload->>'firstName' AS first_name,st.payload->>'lastName' AS last_name,st.payload->>'admissionNumber' AS admission_number,(st.payload->>'active')::boolean AS identity_active FROM course_registrations cr JOIN student_program_registrations p ON p.school_id=cr.school_id AND p.id=cr.registration_id JOIN sync_records st ON st.school_id=cr.school_id AND st.entity_type='student' AND st.entity_id=cr.student_id AND NOT st.deleted WHERE cr.school_id=$1 AND cr.offering_id=$2 ORDER BY cr.id LIMIT 501",
        [s, id],
      )
    ).rows;
    if (rows.length > 500) fail(413, "TEACHING_CONTEXT_LIMIT");
    return rows;
  }
  const checked = (fn) => {
    try {
      return fn();
    } catch (e) {
      if (e.code?.startsWith("TEACHING_")) fail(400, e.code);
      throw e;
    }
  };
  const version = (r, input) => {
    if ((r?.version ?? 0) !== input.version) fail(409, "STALE_TEACHING_RECORD");
  };
  function history(old, who, action, reason, details = {}) {
    if (old.length >= 200) fail(409, "TEACHING_HISTORY_LIMIT");
    return [
      ...old,
      {
        actor: who.userId,
        at: new Date().toISOString(),
        action,
        reason,
        ...details,
      },
    ];
  }
  return {
    ...createTeachingOperations({ within }),
    async teachingCatalog(token, s, context, query = {}) {
      return within(token, s, context, async (c, who) => {
        await c.query(
          "INSERT INTO teaching_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await one(
          c,
          "SELECT revision FROM teaching_heads WHERE school_id=$1 FOR SHARE",
          [s],
        );
        const revision = await currentRevision(c, s);
        if (query.revision && query.revision !== revision)
          fail(409, "TEACHING_CATALOG_CHANGED");
        if (query.after) v.uuid(query.after);
        const rows = (
          await c.query(
            "SELECT o.id,o.kind,o.version,o.payload||jsonb_build_object('unitName',u.payload->>'name','periodName',p.payload->>'name','campusName',campus.payload->>'name') AS payload FROM academic_entities o JOIN academic_entities u ON u.school_id=o.school_id AND u.id=(o.payload->>'unitId')::uuid JOIN academic_entities p ON p.school_id=o.school_id AND p.id=(o.payload->>'periodId')::uuid JOIN academic_entities campus ON campus.school_id=o.school_id AND campus.id=(o.payload->>'campusId')::uuid WHERE o.school_id=$1 AND o.kind='offering' AND ($2::uuid IS NULL OR o.id>$2) AND ($3 IN ('super_admin','academic_admin') OR ($3='tutor' AND EXISTS(SELECT 1 FROM offering_tutors t WHERE t.school_id=o.school_id AND t.offering_id=o.id AND t.user_id=$4 AND t.active)) OR ($3='student' AND EXISTS(SELECT 1 FROM course_registrations cr WHERE cr.school_id=o.school_id AND cr.offering_id=o.id AND cr.student_id=$5))) ORDER BY o.id LIMIT 101",
            [s, query.after || null, who.role, who.userId, who.studentId],
          )
        ).rows;
        const result = {
          records: rows.slice(0, 100),
          revision,
          next: rows.length > 100 ? rows[99].id : null,
        };
        if (!query.after) {
          result.capabilities = {
            configure: configure(who),
            mark: who.role !== "student",
            publish: configure(who),
            student: who.role === "student",
          };
          result.tutors = configure(who)
            ? (
                await c.query(
                  "SELECT u.id,u.name FROM workspace_assignments a JOIN memberships m ON m.school_id=a.school_id AND m.user_id=a.user_id AND m.active JOIN users u ON u.id=a.user_id WHERE a.school_id=$1 AND a.workspace='tutor' AND a.role='tutor' ORDER BY u.name,u.id LIMIT 1001",
                  [s],
                )
              ).rows
            : [];
          if (result.tutors.length > 1000) fail(413, "TEACHING_CONTEXT_LIMIT");
          result.timetable = (
            await c.query(
              "SELECT m.id,m.offering_id,m.weekday,m.start_minute,m.end_minute,m.location,u.payload->>'name' AS unit_name,p.payload->>'name' AS period_name,p.payload->>'startDate' AS start_date,p.payload->>'endDate' AS end_date FROM teaching_meetings m JOIN academic_entities o ON o.school_id=m.school_id AND o.id=m.offering_id JOIN academic_entities u ON u.school_id=o.school_id AND u.id=(o.payload->>'unitId')::uuid JOIN academic_entities p ON p.school_id=o.school_id AND p.id=(o.payload->>'periodId')::uuid WHERE m.school_id=$1 AND m.active AND ($2 IN ('super_admin','academic_admin') OR ($2='tutor' AND EXISTS(SELECT 1 FROM offering_tutors t WHERE t.school_id=m.school_id AND t.offering_id=m.offering_id AND t.user_id=$3 AND t.active)) OR ($2='student' AND EXISTS(SELECT 1 FROM course_registrations cr WHERE cr.school_id=m.school_id AND cr.offering_id=m.offering_id AND cr.student_id=$4 AND cr.status='registered'))) ORDER BY m.weekday,m.start_minute,m.id LIMIT 2001",
              [s, who.role, who.userId, who.studentId],
            )
          ).rows;
          if (result.timetable.length > 2000)
            fail(413, "TEACHING_CONTEXT_LIMIT");
        }
        return result;
      });
    },
    async teachingDetail(token, s, context, id, query = {}) {
      const attendanceDay = teachingDate(query.day ?? admissionDay());
      return within(token, s, context, async (c, who) => {
        await c.query(
          "SELECT revision FROM admission_heads WHERE school_id=$1 FOR SHARE",
          [s],
        );
        await c.query(
          "SELECT revision FROM academic_heads WHERE school_id=$1 FOR SHARE",
          [s],
        );
        await c.query(
          "SELECT revision FROM teaching_heads WHERE school_id=$1 FOR SHARE",
          [s],
        );
        const offering = await authorizedOffering(c, s, id, who),
          all = await roster(c, s, id),
          self = who.role === "student";
        const rows = self
          ? all.filter((r) => r.student_id === who.studentId)
          : all;
        const courseIds = rows.map((r) => r.id),
          plan = self
            ? null
            : await one(
                c,
                "SELECT version,payload FROM teaching_plans WHERE school_id=$1 AND offering_id=$2",
                [s, id],
              );
        const marks = self
          ? []
          : (
              await c.query(
                "SELECT id,version,assessment_id,course_id,state,score_minor,history FROM teaching_marks WHERE school_id=$1 AND offering_id=$2 ORDER BY id LIMIT 15001",
                [s, id],
              )
            ).rows;
        const attendance = (
          await c.query(
            "SELECT id,version,course_id,day::text,status,history FROM teaching_attendance WHERE school_id=$1 AND offering_id=$2 AND course_id=ANY($3::uuid[]) ORDER BY day,id LIMIT 5001",
            [s, id, courseIds],
          )
        ).rows;
        const assignments = (
          await c.query(
            "SELECT t.user_id,t.active,t.version,u.name FROM offering_tutors t JOIN users u ON u.id=t.user_id WHERE t.school_id=$1 AND t.offering_id=$2 ORDER BY t.user_id LIMIT 101",
            [s, id],
          )
        ).rows;
        const meetings = (
          await c.query(
            "SELECT * FROM teaching_meetings WHERE school_id=$1 AND offering_id=$2 ORDER BY weekday,start_minute,id LIMIT 101",
            [s, id],
          )
        ).rows;
        const publications = (
          await c.query(
            "SELECT * FROM teaching_publications WHERE school_id=$1 AND offering_id=$2 AND ($3::boolean=false OR status='published') ORDER BY created_at,id LIMIT 101",
            [s, id, self],
          )
        ).rows;
        if (
          marks.length > 15000 ||
          attendance.length > 5000 ||
          assignments.length > 100 ||
          meetings.length > 100 ||
          publications.length > 100
        )
          fail(413, "TEACHING_CONTEXT_LIMIT");
        const result = {
          offering,
          attendanceDay,
          attendanceOpen:
            offering.payload.status === "open" &&
            offering.period.status === "open" &&
            attendanceDay <= admissionDay() &&
            attendanceDay >=
              (offering.period.teachingStart ?? offering.period.startDate) &&
            attendanceDay <=
              (offering.period.teachingEnd ?? offering.period.endDate),
          roster: rows.map((r) => ({
            id: r.id,
            studentId: r.student_id,
            name: r.first_name + " " + r.last_name,
            admissionNumber: r.admission_number,
            status: r.status,
            programStatus: r.program_status,
            active: r.identity_active,
            attendanceEligible: enrollmentOnDay(r, attendanceDay, dayOf),
          })),
          plan: plan ?? { version: 0, payload: [] },
          marks,
          attendance: self
            ? attendance.map(({ history, ...row }) => row)
            : attendance,
          assignments: self
            ? assignments.filter((r) => r.active).map((r) => ({ name: r.name }))
            : assignments,
          meetings: self
            ? meetings
                .filter(
                  (r) =>
                    r.active && rows.some((cr) => cr.status === "registered"),
                )
                .map(({ history, ...row }) => row)
            : meetings,
          publications: self
            ? publications.map((p) => ({
                id: p.id,
                created_at: p.created_at,
                status: p.status,
                payload: {
                  assessments: p.payload.assessments,
                  results: p.payload.results.filter(
                    (r) => r.studentId === who.studentId,
                  ),
                },
              }))
            : publications,
        };
        result.revision = await currentRevision(c, s);
        if (Buffer.byteLength(JSON.stringify(result)) > 1048576)
          fail(413, "TEACHING_CONTEXT_LIMIT");
        return result;
      });
    },
    async teachingCommand(token, s, context, request) {
      v.fields(request, ["operationId", "subjectId", "action", "input"]);
      v.uuid(request.operationId);
      v.uuid(request.subjectId);
      return within(token, s, context, async (c, who) => {
        if (who.role === "student") fail(403, "FORBIDDEN");
        await c.query(
          "INSERT INTO admission_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await c.query(
          "SELECT revision FROM admission_heads WHERE school_id=$1 FOR UPDATE",
          [s],
        );
        await c.query(
          "INSERT INTO academic_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await c.query(
          "SELECT revision FROM academic_heads WHERE school_id=$1 FOR SHARE",
          [s],
        );
        await c.query(
          "INSERT INTO teaching_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await c.query(
          "SELECT revision FROM teaching_heads WHERE school_id=$1 FOR UPDATE",
          [s],
        );
        const { action, subjectId: id, input } = request;
        if (
          !["attendance.save", "mark.save"].includes(action) &&
          !configure(who)
        )
          fail(403, "TEACHING_ADMIN_REQUIRED");
        const hash = createHash("sha256")
            .update(JSON.stringify(canonicalAcademic(request)))
            .digest("hex"),
          receipt = await one(
            c,
            "SELECT * FROM teaching_commands WHERE school_id=$1 AND operation_id=$2",
            [s, request.operationId],
          );
        if (receipt) {
          if (receipt.actor_id !== who.userId || receipt.request_hash !== hash)
            fail(409, "OPERATION_REUSED");
          return receipt.response;
        }
        const reason = v.text(input.reason, 2000),
          offeringId = input.offeringId ?? id,
          offering = await authorizedOffering(c, s, offeringId, who);
        let result;
        const live = await one(
          c,
          "SELECT * FROM teaching_publications WHERE school_id=$1 AND offering_id=$2 AND status='published'",
          [s, offeringId],
        );
        if (action === "assignment.save") {
          v.fields(input, [
            "offeringId",
            "userId",
            "active",
            "version",
            "reason",
          ]);
          v.uuid(input.userId);
          if (typeof input.active !== "boolean") fail(400, "INVALID_INPUT");
          if (
            input.active &&
            !(await one(
              c,
              "SELECT 1 FROM memberships m JOIN workspace_assignments a ON a.school_id=m.school_id AND a.user_id=m.user_id WHERE m.school_id=$1 AND m.user_id=$2 AND m.active AND a.workspace='tutor' AND a.role='tutor'",
              [s, input.userId],
            ))
          )
            fail(409, "TEACHING_TUTOR_UNAVAILABLE");
          const old = await one(
            c,
            "SELECT version FROM offering_tutors WHERE school_id=$1 AND offering_id=$2 AND user_id=$3",
            [s, offeringId, input.userId],
          );
          version(old, input);
          result = await one(
            c,
            "INSERT INTO offering_tutors(school_id,offering_id,user_id,active) VALUES($1,$2,$3,$4) ON CONFLICT(school_id,offering_id,user_id) DO UPDATE SET active=$4,version=offering_tutors.version+1 RETURNING *",
            [s, offeringId, input.userId, input.active],
          );
          await assertOfferingSchedule(c, s, offeringId);
        } else if (action === "meeting.save") {
          v.fields(input, [
            "offeringId",
            "version",
            "weekday",
            "startMinute",
            "endMinute",
            "location",
            "active",
            "reason",
          ]);
          if (
            !Number.isInteger(input.weekday) ||
            input.weekday < 1 ||
            input.weekday > 7 ||
            !Number.isInteger(input.startMinute) ||
            input.startMinute < 0 ||
            input.startMinute > 1439 ||
            !Number.isInteger(input.endMinute) ||
            input.endMinute <= input.startMinute ||
            input.endMinute > 1440 ||
            typeof input.active !== "boolean"
          )
            fail(400, "TEACHING_INVALID_MEETING");
          const location = v.text(input.location, 150).normalize("NFKC"),
            old = await one(
              c,
              "SELECT * FROM teaching_meetings WHERE school_id=$1 AND id=$2",
              [s, id],
            );
          version(old, input);
          if (old && old.offering_id !== offeringId)
            fail(409, "TEACHING_REFERENCE_UNAVAILABLE");
          if (
            input.active &&
            !["planned", "open"].includes(offering.payload.status)
          )
            fail(409, "TEACHING_OFFERING_CLOSED");
          result = await one(
            c,
            "INSERT INTO teaching_meetings(school_id,id,offering_id,weekday,start_minute,end_minute,location,location_key,active,history) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(school_id,id) DO UPDATE SET weekday=$4,start_minute=$5,end_minute=$6,location=$7,location_key=$8,active=$9,history=$10,version=teaching_meetings.version+1 RETURNING *",
            [
              s,
              id,
              offeringId,
              input.weekday,
              input.startMinute,
              input.endMinute,
              location,
              location.toLowerCase(),
              input.active,
              JSON.stringify(history(old?.history ?? [], who, action, reason)),
            ],
          );
          await assertOfferingSchedule(c, s, offeringId);
        } else if (action === "plan.save") {
          v.fields(input, ["version", "assessments", "reason"]);
          const old = await one(
            c,
            "SELECT * FROM teaching_plans WHERE school_id=$1 AND offering_id=$2",
            [s, offeringId],
          );
          version(old, input);
          if (
            live ||
            (await one(
              c,
              "SELECT 1 FROM teaching_marks WHERE school_id=$1 AND offering_id=$2 LIMIT 1",
              [s, offeringId],
            ))
          )
            fail(409, "TEACHING_PLAN_LOCKED");
          const assessments = checked(() => teachingPlan(input.assessments));
          if (
            assessments.some(
              (a) =>
                a.date < offering.period.startDate ||
                a.date > offering.period.endDate,
            )
          )
            fail(400, "TEACHING_INVALID_DATE");
          result = await one(
            c,
            "INSERT INTO teaching_plans(school_id,offering_id,payload) VALUES($1,$2,$3) ON CONFLICT(school_id,offering_id) DO UPDATE SET version=teaching_plans.version+1,payload=$3 RETURNING *",
            [s, offeringId, JSON.stringify(assessments)],
          );
        } else if (["attendance.save", "mark.save"].includes(action)) {
          const attendance = action === "attendance.save";
          v.fields(
            input,
            attendance
              ? ["offeringId", "courseId", "version", "day", "status", "reason"]
              : [
                  "offeringId",
                  "courseId",
                  "version",
                  "assessmentId",
                  "state",
                  "scoreMinor",
                  "reason",
                ],
          );
          v.uuid(input.courseId);
          const course = (await roster(c, s, offeringId)).find(
            (r) => r.id === input.courseId,
          );
          if (!course) fail(404, "NOT_FOUND");
          if (
            offering.payload.status !== "open" ||
            offering.period.status !== "open"
          )
            fail(409, "TEACHING_OFFERING_CLOSED");
          if (attendance) {
            if (
              typeof input.day !== "string" ||
              !/^\d{4}-\d{2}-\d{2}$/.test(input.day) ||
              !Number.isFinite(Date.parse(input.day)) ||
              new Date(input.day).toISOString().slice(0, 10) !== input.day ||
              input.day > admissionDay() ||
              input.day <
                (offering.period.teachingStart ?? offering.period.startDate) ||
              input.day >
                (offering.period.teachingEnd ?? offering.period.endDate) ||
              !enrollmentOnDay(course, input.day, dayOf)
            )
              fail(409, "TEACHING_INVALID_ATTENDANCE_DATE");
            if (
              !["present", "absent", "late", "excused"].includes(input.status)
            )
              fail(400, "INVALID_INPUT");
            const old = await one(
              c,
              "SELECT * FROM teaching_attendance WHERE school_id=$1 AND course_id=$2 AND day=$3",
              [s, course.id, input.day],
            );
            version(old, input);
            if (old && old.id !== id) fail(409, "TEACHING_USE_EXISTING_MARK");
            result = await one(
              c,
              "INSERT INTO teaching_attendance(school_id,id,offering_id,course_id,day,status,history) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(school_id,course_id,day) DO UPDATE SET status=$6,history=$7,version=teaching_attendance.version+1 RETURNING id,version,course_id,day::text,status",
              [
                s,
                id,
                offeringId,
                course.id,
                input.day,
                input.status,
                JSON.stringify(
                  history(old?.history ?? [], who, action, reason, {
                    before: old?.status ?? null,
                    after: input.status,
                  }),
                ),
              ],
            );
          } else {
            if (live) fail(409, "TEACHING_RESULTS_PUBLISHED");
            if (
              course.status !== "registered" ||
              course.program_status !== "active" ||
              !course.identity_active
            )
              fail(409, "TEACHING_STUDENT_INACTIVE");
            v.uuid(input.assessmentId);
            const plan = await one(
                c,
                "SELECT payload FROM teaching_plans WHERE school_id=$1 AND offering_id=$2",
                [s, offeringId],
              ),
              a = plan?.payload.find((a) => a.id === input.assessmentId);
            if (!a || a.date > admissionDay())
              fail(409, "TEACHING_ASSESSMENT_UNAVAILABLE");
            if (
              !["scored", "absent"].includes(input.state) ||
              (input.state === "scored" &&
                (!Number.isInteger(input.scoreMinor) ||
                  input.scoreMinor < 0 ||
                  input.scoreMinor > a.maxScoreMinor)) ||
              (input.state === "absent" && input.scoreMinor !== null)
            )
              fail(400, "TEACHING_INVALID_SCORE");
            const old = await one(
              c,
              "SELECT * FROM teaching_marks WHERE school_id=$1 AND offering_id=$2 AND course_id=$3 AND assessment_id=$4",
              [s, offeringId, course.id, a.id],
            );
            version(old, input);
            if (old && old.id !== id) fail(409, "TEACHING_USE_EXISTING_MARK");
            result = await one(
              c,
              "INSERT INTO teaching_marks(school_id,id,offering_id,assessment_id,course_id,state,score_minor,history) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(school_id,offering_id,assessment_id,course_id) DO UPDATE SET state=$6,score_minor=$7,history=$8,version=teaching_marks.version+1 RETURNING id,version,assessment_id,course_id,state,score_minor",
              [
                s,
                id,
                offeringId,
                a.id,
                course.id,
                input.state,
                input.scoreMinor,
                JSON.stringify(
                  history(old?.history ?? [], who, action, reason, {
                    before: old
                      ? { state: old.state, score: old.score_minor }
                      : null,
                    after: { state: input.state, score: input.scoreMinor },
                  }),
                ),
              ],
            );
          }
        } else if (action === "results.publish") {
          v.fields(input, ["offeringId", "revision", "reason"]);
          const revision = await currentRevision(c, s);
          if (revision !== input.revision) fail(409, "STALE_TEACHING_RECORD");
          if (live) fail(409, "TEACHING_RESULTS_PUBLISHED");
          const plan = await one(
            c,
            "SELECT * FROM teaching_plans WHERE school_id=$1 AND offering_id=$2",
            [s, offeringId],
          );
          if (!plan) fail(409, "TEACHING_PLAN_REQUIRED");
          const courses = (await roster(c, s, offeringId)).filter(
            (r) =>
              r.status === "registered" &&
              r.program_status === "active" &&
              r.identity_active,
          );
          if (!courses.length) fail(409, "TEACHING_ROSTER_EMPTY");
          const marks = (
            await c.query(
              "SELECT assessment_id,course_id,state,score_minor FROM teaching_marks WHERE school_id=$1 AND offering_id=$2",
              [s, offeringId],
            )
          ).rows;
          const payload = {
            assessments: plan.payload,
            planVersion: plan.version,
            results: courses.map((r) => ({
              courseId: r.id,
              studentId: r.student_id,
              name: r.first_name + " " + r.last_name,
              admissionNumber: r.admission_number,
              marks: marks.filter((m) => m.course_id === r.id),
              totalHundredths: checked(() =>
                weightedResult(
                  plan.payload,
                  marks.filter((m) => m.course_id === r.id),
                ),
              ),
            })),
          };
          if (Buffer.byteLength(JSON.stringify(payload)) > 1048576)
            fail(413, "TEACHING_CONTEXT_LIMIT");
          result = await one(
            c,
            "INSERT INTO teaching_publications(school_id,id,offering_id,payload,created_by,reason) VALUES($1,$2,$3,$4,$5,$6) RETURNING id,status,version",
            [s, id, offeringId, payload, who.userId, reason],
          );
        } else if (action === "results.withdraw") {
          v.fields(input, ["offeringId", "version", "reason"]);
          const old = await one(
            c,
            "SELECT * FROM teaching_publications WHERE school_id=$1 AND id=$2 AND offering_id=$3",
            [s, id, offeringId],
          );
          if (!old) fail(404, "NOT_FOUND");
          version(old, input);
          if (old.status !== "published")
            fail(409, "TEACHING_PUBLICATION_WITHDRAWN");
          result = await one(
            c,
            "UPDATE teaching_publications SET status='withdrawn',version=version+1,withdrawn_by=$3,withdrawn_at=now(),withdraw_reason=$4 WHERE school_id=$1 AND id=$2 RETURNING id,status,version",
            [s, id, who.userId, reason],
          );
        } else fail(400, "TEACHING_INVALID_COMMAND");
        await c.query(
          "UPDATE teaching_heads SET revision=revision+1 WHERE school_id=$1",
          [s],
        );
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
          [
            s,
            who.userId,
            "teaching." + action,
            id,
            {
              offeringId,
              reason,
              userId: input.userId ?? null,
              courseId: input.courseId ?? null,
              assessmentId: input.assessmentId ?? null,
              active: input.active ?? null,
            },
          ],
        );
        const response = { record: result };
        await c.query(
          "INSERT INTO teaching_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, request.operationId, who.userId, hash, response],
        );
        return response;
      });
    },
  };
}

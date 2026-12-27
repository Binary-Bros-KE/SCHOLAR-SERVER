import { createHash, randomUUID } from "node:crypto";
import { authorizeWebRoles } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { cohortInput } from "./domain/cohort.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";

export const COHORT_MANAGERS = ["super_admin", "registrar", "academic_admin"];
export const cohortSelect = `c.id,c.name,c.course_id AS "courseId",co.payload->>'name' AS "courseName",co.payload->>'color' AS "courseColor",
 c.tutor_employee_id AS "tutorId",NULLIF(concat_ws(' ',t.first_name,t.last_name),'') AS "tutorName",c.schedule,
 c.start_date::text AS "startDate",c.end_date::text AS "endDate",c.capacity,c.status,c.version,c.created_at AS "createdAt",
 (SELECT count(*) FROM cohort_members m WHERE m.school_id=c.school_id AND m.cohort_id=c.id AND m.left_at IS NULL)::int AS students`;
export const cohortFrom = `cohorts c JOIN courses co ON co.school_id=c.school_id AND co.id=c.course_id
 LEFT JOIN employees t ON t.school_id=c.school_id AND t.id=c.tutor_employee_id`;

async function lockCohort(c, s, id) {
  v.uuid(id);
  const row = (await c.query(`SELECT ${cohortSelect} FROM ${cohortFrom} WHERE c.school_id=$1 AND c.id=$2 FOR UPDATE OF c`, [s, id])).rows[0];
  if (!row) fail(404, "COHORT_NOT_FOUND");
  return row;
}
// Puts an enrolled student in a cohort of their course. Used by the Cohorts page and by admission.
export async function addCohortMember(c, s, actor, cohortId, studentId) {
  const cohort = await lockCohort(c, s, cohortId);
  if (cohort.status !== "active") fail(409, "COHORT_ARCHIVED");
  v.uuid(studentId);
  const enrolled = (
    await c.query(
      "SELECT 1 FROM course_enrollments WHERE school_id=$1 AND course_id=$2 AND student_id=$3 AND status='active'",
      [s, cohort.courseId, studentId],
    )
  ).rowCount;
  if (!enrolled) fail(409, "COHORT_STUDENT_NOT_IN_COURSE");
  const current = (
    await c.query(
      "SELECT cohort_id FROM cohort_members WHERE school_id=$1 AND course_id=$2 AND student_id=$3 AND left_at IS NULL",
      [s, cohort.courseId, studentId],
    )
  ).rows[0];
  if (current) fail(409, current.cohort_id === cohortId ? "COHORT_ALREADY_MEMBER" : "COHORT_STUDENT_IN_OTHER_COHORT");
  const count = (
    await c.query("SELECT count(*)::int AS n FROM cohort_members WHERE school_id=$1 AND cohort_id=$2 AND left_at IS NULL", [s, cohortId])
  ).rows[0].n;
  if (cohort.capacity && count >= cohort.capacity) fail(409, "COHORT_FULL");
  const id = randomUUID();
  await c.query(
    "INSERT INTO cohort_members(school_id,id,cohort_id,course_id,student_id,added_by) VALUES($1,$2,$3,$4,$5,$6)",
    [s, id, cohortId, cohort.courseId, studentId, actor],
  );
  return { id, cohortId, cohortName: cohort.name };
}

// Active cohorts, for the admission forms' optional cohort choice.
export async function activeCohorts(c, s, courseId = null) {
  return (
    await c.query(
      `SELECT ${cohortSelect} FROM ${cohortFrom} WHERE c.school_id=$1 AND c.status='active' AND ($2::uuid IS NULL OR c.course_id=$2) ORDER BY lower(c.name)`,
      [s, courseId],
    )
  ).rows;
}

export function createCohortService(pool, { withSchool }) {
  const within = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        await authorizeWebRoles(c, token, s, user.user_id, m, context, COHORT_MANAGERS);
        return work(c, user.user_id);
      },
      true,
    );
  // Tutors are current employees whose login has the tutor dashboard.
  const tutors = async (c, s) =>
    (
      await c.query(
        `SELECT e.id,concat_ws(' ',e.first_name,e.last_name) AS name,e.position FROM employees e
         JOIN workspace_assignments a ON a.school_id=e.school_id AND a.user_id=e.user_id AND a.workspace='tutor'
         WHERE e.school_id=$1 AND e.status<>'ended' ORDER BY lower(e.first_name),lower(e.last_name)`,
        [s],
      )
    ).rows;
  async function checkTutor(c, s, tutorId) {
    if (tutorId === null) return;
    if (!(await tutors(c, s)).some((t) => t.id === tutorId)) fail(400, "COHORT_INVALID_TUTOR");
  }
  const studentName = `concat_ws(' ',r.payload->>'firstName',r.payload->>'lastName')`;
  return {
    cohorts(token, s, context, query = {}) {
      const status = String(query.status || "active"),
        search = String(query.search ?? "").trim(),
        courseId = query.courseId ? v.uuid(query.courseId) : null;
      if (!["active", "archived", "all"].includes(status) || search.length > 100) fail(400, "INVALID_INPUT");
      return within(token, s, context, async (c) => {
        const rows = (
          await c.query(
            `SELECT ${cohortSelect} FROM ${cohortFrom} WHERE c.school_id=$1 AND ($2='all' OR c.status=$2) AND ($3::uuid IS NULL OR c.course_id=$3)
             AND ($4='' OR position(lower($4) IN lower(concat_ws(' ',c.name,co.payload->>'name',t.first_name,t.last_name)))>0)
             ORDER BY c.status,lower(c.name) LIMIT 300`,
            [s, status, courseId, search],
          )
        ).rows;
        const stats = (
          await c.query(
            `SELECT count(*) FILTER (WHERE status='active')::int AS active,count(*) FILTER (WHERE status='archived')::int AS archived,
              (SELECT count(*) FROM cohort_members m JOIN cohorts x ON x.school_id=m.school_id AND x.id=m.cohort_id AND x.status='active' WHERE m.school_id=$1 AND m.left_at IS NULL)::int AS placed,
              (SELECT count(*) FROM course_enrollments e WHERE e.school_id=$1 AND e.status='active' AND NOT EXISTS
                (SELECT 1 FROM cohort_members m WHERE m.school_id=e.school_id AND m.course_id=e.course_id AND m.student_id=e.student_id AND m.left_at IS NULL))::int AS unplaced
             FROM cohorts WHERE school_id=$1`,
            [s],
          )
        ).rows[0];
        const courses = (
          await c.query("SELECT id,payload->>'name' AS name,payload->>'color' AS color FROM courses WHERE school_id=$1 AND status='active' ORDER BY lower(payload->>'name')", [s])
        ).rows;
        return { rows, stats, courses, tutors: await tutors(c, s) };
      });
    },
    cohortDetail(token, s, context, id) {
      id = v.uuid(id);
      return within(token, s, context, async (c) => {
        const cohort = (await c.query(`SELECT ${cohortSelect} FROM ${cohortFrom} WHERE c.school_id=$1 AND c.id=$2`, [s, id])).rows[0];
        if (!cohort) fail(404, "COHORT_NOT_FOUND");
        const members = (
          await c.query(
            `SELECT m.student_id AS id,${studentName} AS name,r.payload->>'admissionNumber' AS "admissionNumber",m.joined_at AS "joinedAt"
             FROM cohort_members m JOIN sync_records r ON r.school_id=m.school_id AND r.entity_type='student' AND r.entity_id=m.student_id
             WHERE m.school_id=$1 AND m.cohort_id=$2 AND m.left_at IS NULL ORDER BY lower(r.payload->>'firstName'),lower(r.payload->>'lastName')`,
            [s, id],
          )
        ).rows;
        const history = (
          await c.query(
            `SELECT m.student_id AS id,${studentName} AS name,m.joined_at AS "joinedAt",m.left_at AS "leftAt",m.left_reason AS "leftReason",x.name AS "transferredTo"
             FROM cohort_members m JOIN sync_records r ON r.school_id=m.school_id AND r.entity_type='student' AND r.entity_id=m.student_id
             LEFT JOIN cohorts x ON x.school_id=m.school_id AND x.id=m.transferred_to
             WHERE m.school_id=$1 AND m.cohort_id=$2 AND m.left_at IS NOT NULL ORDER BY m.left_at DESC LIMIT 50`,
            [s, id],
          )
        ).rows;
        // Where members can be moved: other active cohorts of the same course.
        const siblings = (
          await c.query(
            `SELECT ${cohortSelect} FROM ${cohortFrom} WHERE c.school_id=$1 AND c.course_id=$2 AND c.id<>$3 AND c.status='active' ORDER BY lower(c.name)`,
            [s, cohort.courseId, id],
          )
        ).rows;
        return { cohort, members, history, siblings, tutors: await tutors(c, s) };
      });
    },
    // Students enrolled in the cohort's course who are not yet in any cohort for it.
    cohortCandidates(token, s, context, id, search = "") {
      id = v.uuid(id);
      search = String(search).trim();
      if (search.length > 100) fail(400, "INVALID_INPUT");
      return within(token, s, context, async (c) => {
        const cohort = (await c.query("SELECT course_id FROM cohorts WHERE school_id=$1 AND id=$2", [s, id])).rows[0];
        if (!cohort) fail(404, "COHORT_NOT_FOUND");
        const rows = (
          await c.query(
            `SELECT r.entity_id AS id,${studentName} AS name,r.payload->>'admissionNumber' AS "admissionNumber",e.enrolled_at AS "enrolledAt"
             FROM course_enrollments e JOIN sync_records r ON r.school_id=e.school_id AND r.entity_type='student' AND r.entity_id=e.student_id AND NOT r.deleted
             WHERE e.school_id=$1 AND e.course_id=$2 AND e.status='active'
               AND NOT EXISTS (SELECT 1 FROM cohort_members m WHERE m.school_id=e.school_id AND m.course_id=e.course_id AND m.student_id=e.student_id AND m.left_at IS NULL)
               AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',${studentName},r.payload->>'admissionNumber')))>0)
             ORDER BY e.enrolled_at DESC LIMIT 101`,
            [s, cohort.course_id, search],
          )
        ).rows;
        return { rows: rows.slice(0, 100), hasMore: rows.length > 100 };
      });
    },
    cohortCommand(token, s, context, input) {
      v.fields(input, ["operationId", "action", "id", "version", "input"], ["operationId", "action", "input"]);
      v.uuid(input.operationId);
      const { action } = input,
        body = input.input;
      if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "INVALID_INPUT");
      const requestHash = createHash("sha256").update(JSON.stringify(canonicalAcademic(input))).digest("hex");
      return within(token, s, context, async (c, actor) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,918))", [s]);
        const old = (await c.query("SELECT * FROM cohort_commands WHERE school_id=$1 AND operation_id=$2", [s, input.operationId])).rows[0];
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash) fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        const nameTaken = async (name, except) =>
          (await c.query("SELECT 1 FROM cohorts WHERE school_id=$1 AND status='active' AND lower(name)=lower($2) AND id<>$3", [s, name, except])).rowCount;
        let result;
        if (action === "cohort.create") {
          const d = cohortInput(body, true);
          if (!(await c.query("SELECT 1 FROM courses WHERE school_id=$1 AND id=$2 AND status='active'", [s, d.courseId])).rowCount)
            fail(400, "COHORT_INVALID_COURSE");
          await checkTutor(c, s, d.tutorId);
          const id = randomUUID();
          if (await nameTaken(d.name, id)) fail(409, "COHORT_NAME_TAKEN");
          await c.query(
            "INSERT INTO cohorts(school_id,id,course_id,name,tutor_employee_id,schedule,start_date,end_date,capacity,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
            [s, id, d.courseId, d.name, d.tutorId, d.schedule, d.startDate, d.endDate, d.capacity, actor],
          );
          result = { id, name: d.name };
        } else {
          const cohort = await lockCohort(c, s, input.id);
          const stale = () => {
            if (input.version !== cohort.version) fail(409, "STALE_COHORT");
          };
          const bump = () => c.query("UPDATE cohorts SET version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2", [s, cohort.id]);
          if (action === "cohort.update") {
            stale();
            const d = cohortInput(body, false);
            await checkTutor(c, s, d.tutorId);
            if (cohort.status === "active" && (await nameTaken(d.name, cohort.id))) fail(409, "COHORT_NAME_TAKEN");
            if (d.capacity && d.capacity < cohort.students) fail(409, "COHORT_CAPACITY_BELOW_STUDENTS");
            await c.query(
              "UPDATE cohorts SET name=$3,tutor_employee_id=$4,schedule=$5,start_date=$6,end_date=$7,capacity=$8,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
              [s, cohort.id, d.name, d.tutorId, d.schedule, d.startDate, d.endDate, d.capacity],
            );
            result = { id: cohort.id, name: d.name };
          } else if (action === "cohort.archive" || action === "cohort.restore") {
            stale();
            v.fields(body, []);
            const next = action === "cohort.archive" ? "archived" : "active";
            if (cohort.status === next) fail(409, "COHORT_UNCHANGED");
            if (next === "active" && (await nameTaken(cohort.name, cohort.id))) fail(409, "COHORT_NAME_TAKEN");
            // Archiving keeps its students as members, so the cohort stays their record for that course.
            await c.query("UPDATE cohorts SET status=$3,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2", [s, cohort.id, next]);
            result = { id: cohort.id, status: next };
          } else if (action === "cohort.delete") {
            stale();
            v.fields(body, []);
            if (cohort.students) fail(409, "COHORT_HAS_STUDENTS");
            await c.query("DELETE FROM cohort_members WHERE school_id=$1 AND cohort_id=$2", [s, cohort.id]);
            await c.query("UPDATE cohort_members SET transferred_to=NULL WHERE school_id=$1 AND transferred_to=$2", [s, cohort.id]);
            await c.query("DELETE FROM cohorts WHERE school_id=$1 AND id=$2", [s, cohort.id]);
            result = { deleted: true, name: cohort.name };
          } else if (action === "member.add") {
            v.fields(body, ["studentIds"]);
            if (!Array.isArray(body.studentIds) || !body.studentIds.length || body.studentIds.length > 200 || new Set(body.studentIds).size !== body.studentIds.length)
              fail(400, "INVALID_INPUT");
            for (const studentId of body.studentIds) await addCohortMember(c, s, actor, cohort.id, studentId);
            await bump();
            result = { added: body.studentIds.length };
          } else if (action === "member.remove" || action === "member.transfer") {
            v.fields(body, action === "member.remove" ? ["studentId"] : ["studentId", "toCohortId"]);
            v.uuid(body.studentId);
            const member = (
              await c.query("SELECT id FROM cohort_members WHERE school_id=$1 AND cohort_id=$2 AND student_id=$3 AND left_at IS NULL FOR UPDATE", [s, cohort.id, body.studentId])
            ).rows[0];
            if (!member) fail(404, "COHORT_MEMBER_NOT_FOUND");
            let target = null;
            if (action === "member.transfer") {
              target = await lockCohort(c, s, body.toCohortId);
              if (target.id === cohort.id) fail(400, "INVALID_INPUT");
              // A cohort only holds students of its own course.
              if (target.courseId !== cohort.courseId) fail(409, "COHORT_DIFFERENT_COURSE");
            }
            await c.query(
              "UPDATE cohort_members SET left_at=now(),left_reason=$4,transferred_to=$5,removed_by=$6 WHERE school_id=$1 AND id=$2 AND cohort_id=$3",
              [s, member.id, cohort.id, target ? "transferred" : "removed", target?.id ?? null, actor],
            );
            if (target) await addCohortMember(c, s, actor, target.id, body.studentId);
            await bump();
            result = { [target ? "transferredTo" : "removed"]: target?.name ?? true };
          } else fail(400, "INVALID_INPUT");
        }
        await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)", [
          s,
          actor,
          action,
          input.id ?? result.id,
          { ...body },
        ]);
        await c.query("INSERT INTO cohort_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)", [
          s,
          input.operationId,
          actor,
          requestHash,
          result,
        ]);
        return result;
      });
    },
  };
}

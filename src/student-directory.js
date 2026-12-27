import { authorizeWebRoles } from "./web-context.js";
import { fail } from "./errors.js";
import { hashPassword } from "./security.js";
import * as v from "./validation.js";

// The institution-wide student list for administrators, with each student's admission record.
// Scoped roles (registrars, tutors) keep using /web/records, which limits them to their students.
const STATUS = ["active", "archived", "all"];
// A graduate moves to Alumni: they hold a live certificate and have no course still in progress.
// Someone still taking another course stays a student; revoking the certificate brings them back.
const isAlumnus = (r) => `EXISTS(SELECT 1 FROM graduations g WHERE g.school_id=${r}.school_id AND g.student_id=${r}.entity_id AND g.status='graduated')
  AND NOT EXISTS(SELECT 1 FROM course_enrollments e WHERE e.school_id=${r}.school_id AND e.student_id=${r}.entity_id AND e.status='active'
    AND NOT EXISTS(SELECT 1 FROM graduations g WHERE g.school_id=e.school_id AND g.enrollment_id=e.id AND g.status='graduated'))`;
// The student's own sign-in: the login whose student workspace covers this student.
const studentLogin = async (c, s, studentId) =>
  (
    await c.query(
      `SELECT u.id,u.email,u.photo,
         EXISTS(SELECT 1 FROM workspace_assignments o WHERE o.school_id=w.school_id AND o.user_id=u.id AND o.workspace<>'student') AS staff
       FROM workspace_assignments w JOIN users u ON u.id=w.user_id AND u.school_id=w.school_id
       WHERE w.school_id=$1 AND w.workspace='student' AND $2=ANY(w.scope_ids) ORDER BY u.email LIMIT 1`,
      [s, studentId],
    )
  ).rows[0] ?? null;
export function createStudentDirectoryService(pool, { withSchool }) {
  const within = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        await authorizeWebRoles(c, token, s, user.user_id, m, context, ["super_admin"]);
        return work(c, user.user_id);
      },
      true,
    );
  return {
    adminStudents(token, s, context, query = {}) {
      const offset = Number(query.offset ?? 0),
        search = String(query.search ?? "").trim(),
        status = String(query.status || "active");
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset > 100000 ||
        search.length > 200 ||
        !STATUS.includes(status)
      )
        fail(400, "INVALID_INPUT");
      return within(token, s, context, async (c) => {
        const rows = (
          await c.query(
            `SELECT r.entity_id AS id,r.payload,a.payload AS admission,a.created_at AS admitted_at,
               EXISTS(SELECT 1 FROM workspace_assignments w JOIN users u ON u.id=w.user_id AND u.school_id=w.school_id
                 WHERE w.school_id=r.school_id AND w.workspace='student' AND r.entity_id=ANY(w.scope_ids) AND u.photo IS NOT NULL) AS photo
             FROM sync_records r
             LEFT JOIN LATERAL (SELECT payload,created_at FROM student_admissions sa WHERE sa.school_id=r.school_id AND sa.student_id=r.entity_id ORDER BY created_at DESC LIMIT 1) a ON true
             WHERE r.school_id=$1 AND r.entity_type='student' AND NOT r.deleted AND NOT (${isAlumnus("r")})
               AND ($4='all' OR ($4='active')=COALESCE((r.payload->>'active')::boolean,true))
               AND ($2='' OR position(lower($2) IN lower(concat_ws(' ',r.payload->>'firstName',r.payload->>'lastName',r.payload->>'admissionNumber',a.payload->>'email',a.payload->>'phone',a.payload#>>'{course,name}')))>0)
             ORDER BY a.created_at DESC NULLS LAST,lower(r.payload->>'lastName'),r.entity_id LIMIT 51 OFFSET $3`,
            [s, search, offset, status],
          )
        ).rows;
        const stats = (
          await c.query(
            `SELECT count(*) FILTER (WHERE COALESCE((r.payload->>'active')::boolean,true) AND NOT (${isAlumnus("r")}))::int AS active,
                    count(*) FILTER (WHERE NOT COALESCE((r.payload->>'active')::boolean,true) AND NOT (${isAlumnus("r")}))::int AS archived,
                    (SELECT count(*) FROM student_admissions WHERE school_id=$1 AND created_at>=date_trunc('month',now()))::int AS month,
                    (SELECT count(DISTINCT course_id) FROM course_enrollments WHERE school_id=$1 AND status='active')::int AS courses
             FROM sync_records r WHERE r.school_id=$1 AND r.entity_type='student' AND NOT r.deleted`,
            [s],
          )
        ).rows[0];
        return { rows: rows.slice(0, 50), hasMore: rows.length > 50, stats };
      });
    },
    adminStudentDetail(token, s, context, id) {
      id = v.uuid(id);
      return within(token, s, context, async (c) => {
        const student = (
          await c.query(
            "SELECT entity_id AS id,payload,updated_at FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted",
            [s, id],
          )
        ).rows[0];
        if (!student) fail(404, "STUDENT_NOT_FOUND");
        const admission = (
          await c.query(
            "SELECT payload,academic_year,created_at FROM student_admissions WHERE school_id=$1 AND student_id=$2 ORDER BY created_at DESC LIMIT 1",
            [s, id],
          )
        ).rows[0];
        const courses = (
          await c.query(
            "SELECT e.id,e.status,e.enrolled_at,c.payload->>'name' AS name,c.payload->>'duration' AS duration FROM course_enrollments e JOIN courses c ON c.school_id=e.school_id AND c.id=e.course_id WHERE e.school_id=$1 AND e.student_id=$2 ORDER BY e.enrolled_at DESC",
            [s, id],
          )
        ).rows;
        const application = (
          await c.query(
            "SELECT id,created_at FROM student_applications WHERE school_id=$1 AND student_id=$2 ORDER BY created_at DESC LIMIT 1",
            [s, id],
          )
        ).rows[0];
        // Everything the student has paid (admission fee, Finance payments), newest first,
        // including cancelled ones so a reversal can be confirmed too.
        const payments = (
          await c.query(
            `SELECT t.id,t.number,t.amount_minor::text AS "amountMinor",t.occurred_on::text AS "paidOn",t.description,
              t.payment_method AS "paymentMethod",t.reference,t.status,t.cancel_reason AS "cancelReason",t.cancelled_at AS "cancelledAt",
              p.number AS "receiptNumber"
             FROM transactions t LEFT JOIN finance_payments p ON p.school_id=t.school_id AND t.source='finance-payment' AND p.id=t.source_id
             WHERE t.school_id=$1 AND t.student_id=$2 AND t.direction='in' ORDER BY t.occurred_on DESC,t.created_at DESC LIMIT 200`,
            [s, id],
          )
        ).rows;
        const login = await studentLogin(c, s, id);
        return {
          student,
          admission: admission ?? null,
          courses,
          application: application ?? null,
          payments,
          login: login && { email: login.email, canReset: !login.staff },
          // The photo the student set in their own Settings, if any.
          photo: login?.photo ?? null,
        };
      });
    },
    // A student's own profile photo, for the small picture beside their name in the list.
    adminStudentPhoto(token, s, context, id) {
      id = v.uuid(id);
      return within(token, s, context, async (c) => {
        const photo = (await studentLogin(c, s, id))?.photo;
        const match = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(photo ?? "");
        if (!match) fail(404, "NOT_FOUND");
        return { contentType: match[1], data: Buffer.from(match[2], "base64") };
      });
    },
    // An administrator sets a new password for a student who can't reset it by email (no access
    // to their inbox, a quiz waiting). Every session of that login is signed out.
    adminStudentPassword(token, s, context, input) {
      v.fields(input, ["studentId", "password"]);
      const studentId = v.uuid(input.studentId);
      const password = v.password(input.password);
      return within(token, s, context, async (c, actor) => {
        if (!(await c.query("SELECT 1 FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted", [s, studentId])).rowCount)
          fail(404, "STUDENT_NOT_FOUND");
        const login = await studentLogin(c, s, studentId);
        if (!login) fail(404, "STUDENT_LOGIN_NOT_FOUND");
        // A login that also works as staff is changed from Employees, not from a student record.
        if (login.staff) fail(409, "STUDENT_LOGIN_IS_STAFF");
        await c.query("UPDATE users SET password_hash=$3 WHERE school_id=$1 AND id=$2", [s, login.id, await hashPassword(password)]);
        await c.query("UPDATE sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL", [login.id]);
        await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'student.password_reset',$3,$4)", [
          s,
          actor,
          studentId,
          { email: login.email },
        ]);
        return { reset: true, email: login.email };
      });
    },
  };
}

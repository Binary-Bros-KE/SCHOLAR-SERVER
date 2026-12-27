import { createHash, randomUUID } from "node:crypto";
import { authorizeWebRoles, WEB_CONTEXT } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { admissionDay } from "./domain/admissions.js";
import { courseGrade } from "./domain/courses.js";
import { tenantSlug } from "./tenants.js";
import { transaction } from "./database.js";
import { studentFees } from "./fees.js";
import { notifyUsers, studentUsers } from "./notifications.js";
import { hashToken } from "./security.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";

// Graduation: an administrator graduates one student or a whole cohort once their results are
// complete and fees are cleared. Each graduate gets a numbered certificate (shown on their
// dashboard, checkable on the public verification page) and is listed in Alumni.
const GRADUATORS = ["super_admin", "registrar", "academic_admin"],
  READERS = [...GRADUATORS, "auditor"];
const studentName = `concat_ws(' ',r.payload->>'firstName',r.payload->>'lastName')`;
const graduationSelect = `g.id,g.student_id AS "studentId",g.certificate_number AS "certificateNumber",g.graduated_on::text AS "graduatedOn",
 g.final_score::float AS "finalScore",g.payload,g.status,g.revoked_at AS "revokedAt",g.revoke_reason AS "revokeReason",g.created_at AS "createdAt",
 NULLIF(u.name,'') AS "graduatedBy",NULLIF(ru.name,'') AS "revokedBy",g.course_id AS "courseId",g.cohort_id AS "cohortId"`;
const graduationFrom = `graduations g LEFT JOIN users u ON u.id=g.created_by LEFT JOIN users ru ON ru.id=g.revoked_by`;
const civilDay = (x) => {
  const d = typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? new Date(x + "T00:00:00Z") : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== x) fail(400, "GRADUATION_INVALID_DATE");
  return x;
};

// Results are fixed once a student has graduated on them; revoke the graduation to change them.
export async function assertNotGraduated(c, s, enrollmentId) {
  if ((await c.query("SELECT 1 FROM graduations WHERE school_id=$1 AND enrollment_id=$2 AND status='graduated'", [s, enrollmentId])).rowCount)
    fail(409, "GRADUATION_RESULTS_LOCKED");
}

// A student's live graduations, for their dashboard and certificate.
export async function studentGraduations(c, s, studentId) {
  return (
    await c.query(`SELECT ${graduationSelect} FROM ${graduationFrom} WHERE g.school_id=$1 AND g.student_id=$2 AND g.status='graduated' ORDER BY g.graduated_on DESC`, [
      s,
      studentId,
    ])
  ).rows;
}

// What a certificate prints about the institution.
async function institution(c, s) {
  const school = (await c.query("SELECT name,slug FROM schools WHERE id=$1", [s])).rows[0];
  const p = (await c.query("SELECT payload FROM institution_profiles WHERE school_id=$1", [s])).rows[0]?.payload ?? {};
  return {
    name: p.name || school?.name || "",
    abbreviation: p.abbreviation || "",
    // The public page that checks a certificate number: /verify/<slug>.
    slug: school?.slug ?? "",
    logo: p.logo || "",
    location: [p.location?.address, p.location?.city, p.location?.country]
      .map((x) => String(x ?? "").trim().replace(/[\s,]+$/, ""))
      .filter(Boolean)
      .join(", "),
  };
}

export function createGraduationService(pool, { withSchool }) {
  const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
  const within = (token, s, context, roles, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        const role = await authorizeWebRoles(c, token, s, user.user_id, m, context, roles);
        return work(c, user.user_id, role);
      },
      true,
    );
  // Each current member of a cohort with their grade, fee balance and whether they can graduate.
  async function candidates(c, s, cohort) {
    const rows = (
      await c.query(
        `SELECT m.student_id AS id,${studentName} AS name,r.payload->>'admissionNumber' AS "admissionNumber",e.id AS "enrollmentId",
          COALESCE((SELECT jsonb_object_agg(x.exam_id,x.score) FROM course_results x WHERE x.school_id=e.school_id AND x.enrollment_id=e.id),'{}') AS results,
          (SELECT g.id FROM graduations g WHERE g.school_id=m.school_id AND g.enrollment_id=e.id AND g.status='graduated') AS "graduationId",
          (SELECT g.certificate_number FROM graduations g WHERE g.school_id=m.school_id AND g.enrollment_id=e.id AND g.status='graduated') AS "certificateNumber"
         FROM cohort_members m JOIN sync_records r ON r.school_id=m.school_id AND r.entity_type='student' AND r.entity_id=m.student_id
         LEFT JOIN course_enrollments e ON e.school_id=m.school_id AND e.course_id=m.course_id AND e.student_id=m.student_id AND e.status='active'
         WHERE m.school_id=$1 AND m.cohort_id=$2 AND m.left_at IS NULL ORDER BY lower(${studentName}),m.student_id`,
        [s, cohort.id],
      )
    ).rows;
    const exams = cohort.exams ?? [];
    const out = [];
    for (const r of rows) {
      const results = Object.fromEntries(Object.entries(r.results).map(([k, x]) => [k, Number(x)]));
      const grade = courseGrade(exams, results);
      const fees = (await studentFees(c, s, r.id)).student;
      const balanceMinor = fees?.balanceMinor ?? "0";
      const issues = [];
      if (!r.enrollmentId) issues.push("NOT_ENROLLED");
      if (!grade.complete) issues.push("RESULTS_INCOMPLETE");
      if (BigInt(balanceMinor) > 0n) issues.push("FEES_OUTSTANDING");
      out.push({
        id: r.id,
        name: r.name,
        admissionNumber: r.admissionNumber,
        enrollmentId: r.enrollmentId,
        results,
        grade,
        balanceMinor,
        graduationId: r.graduationId,
        certificateNumber: r.certificateNumber,
        issues: r.graduationId ? [] : issues,
      });
    }
    return out;
  }
  async function cohortFor(c, s, id, lock = false) {
    v.uuid(id);
    const cohort = await one(
      c,
      `SELECT z.id,z.name,z.status,z.course_id AS "courseId",co.payload->>'name' AS "courseName",co.payload->>'duration' AS duration,
        co.payload->'exams' AS exams,co.payload->>'color' AS "courseColor"
       FROM cohorts z JOIN courses co ON co.school_id=z.school_id AND co.id=z.course_id WHERE z.school_id=$1 AND z.id=$2${lock ? " FOR UPDATE OF z" : ""}`,
      [s, id],
    );
    if (!cohort) fail(404, "COHORT_NOT_FOUND");
    return cohort;
  }
  return {
    // Cohorts to graduate from, with how many have already graduated.
    graduationCohorts(token, s, context) {
      return within(token, s, context, GRADUATORS, async (c, actor, role) => {
        const cohorts = (
          await c.query(
            `SELECT z.id,z.name,z.status,co.payload->>'name' AS "courseName",co.payload->>'color' AS "courseColor",z.end_date::text AS "endDate",
              (SELECT count(*) FROM cohort_members m WHERE m.school_id=z.school_id AND m.cohort_id=z.id AND m.left_at IS NULL)::int AS students,
              (SELECT count(*) FROM graduations g WHERE g.school_id=z.school_id AND g.cohort_id=z.id AND g.status='graduated')::int AS graduated
             FROM cohorts z JOIN courses co ON co.school_id=z.school_id AND co.id=z.course_id
             WHERE z.school_id=$1 ORDER BY z.status,z.end_date NULLS LAST,lower(z.name)`,
            [s],
          )
        ).rows;
        return { cohorts, today: admissionDay(), canWaiveFees: role === "super_admin" };
      });
    },
    graduationCohort(token, s, context, id) {
      return within(token, s, context, GRADUATORS, async (c) => {
        const cohort = await cohortFor(c, s, id);
        return { cohort, students: await candidates(c, s, cohort) };
      });
    },
    alumni(token, s, context, query = {}) {
      const search = String(query.search ?? "").trim(),
        status = String(query.status || "graduated"),
        offset = query.offset === undefined || query.offset === null || query.offset === "" ? 0 : Number(query.offset);
      if (!["graduated", "revoked", "all"].includes(status) || search.length > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000)
        fail(400, "INVALID_INPUT");
      return within(token, s, context, READERS, async (c, actor, role) => {
        const rows = (
          await c.query(
            `SELECT ${graduationSelect} FROM ${graduationFrom}
             WHERE g.school_id=$1 AND ($2='all' OR g.status=$2)
               AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',g.certificate_number,g.payload->>'studentName',g.payload->>'admissionNumber',g.payload->>'courseName',g.payload->>'cohortName')))>0)
             ORDER BY g.graduated_on DESC,g.created_at DESC LIMIT 51 OFFSET $4`,
            [s, status, search, offset],
          )
        ).rows;
        const stats = await one(
          c,
          `SELECT count(*) FILTER (WHERE status='graduated')::int AS graduated,
            count(*) FILTER (WHERE status='graduated' AND extract(year FROM graduated_on)=extract(year FROM (now() AT TIME ZONE 'Africa/Nairobi')))::int AS "thisYear",
            count(DISTINCT course_id) FILTER (WHERE status='graduated')::int AS courses,
            count(*) FILTER (WHERE status='revoked')::int AS revoked,
            round(avg(final_score) FILTER (WHERE status='graduated'))::int AS "averageScore"
           FROM graduations WHERE school_id=$1`,
          [s],
        );
        return { rows: rows.slice(0, 50), hasMore: rows.length > 50, stats, canRevoke: role === "super_admin" };
      });
    },
    certificate(token, s, context, id) {
      id = v.uuid(id);
      return within(token, s, context, READERS, async (c) => {
        const g = await one(c, `SELECT ${graduationSelect} FROM ${graduationFrom} WHERE g.school_id=$1 AND g.id=$2`, [s, id]);
        if (!g) fail(404, "GRADUATION_NOT_FOUND");
        return { graduation: g, institution: await institution(c, s) };
      });
    },
    // The student's own certificates.
    myCertificates(token, s, context) {
      return withSchool(
        token,
        s,
        false,
        async (c, user) => {
          if (!context?.[WEB_CONTEXT] || context.legacy || context.workspace !== "student") fail(403, "FORBIDDEN");
          if (!(await one(c, "SELECT 1 FROM browser_sessions WHERE token_hash=$1", [hashToken(token)]))) fail(401, "UNAUTHORIZED");
          const a = await one(c, "SELECT role,scope_ids FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='student'", [s, user.user_id]);
          if (!a || a.role !== "student" || a.scope_ids.length !== 1) fail(403, "WORKSPACE_FORBIDDEN");
          const rows = (await studentGraduations(c, s, a.scope_ids[0])).map(({ graduatedBy, revokedBy, revokeReason, ...g }) => g);
          return { certificates: rows, institution: await institution(c, s) };
        },
        true,
      );
    },
    // Public check of a certificate number, for employers. Shows only what the certificate shows.
    verifyCertificate(slug, number) {
      tenantSlug(slug);
      const n = String(number ?? "").trim().toUpperCase();
      if (!/^[A-Z0-9-]{3,40}$/.test(n)) fail(400, "GRADUATION_INVALID_NUMBER");
      return transaction(pool, async (c) => {
        const school = await one(c, "SELECT id,name FROM schools WHERE slug=$1 AND status='active'", [slug]);
        if (!school) fail(404, "TENANT_NOT_FOUND");
        const g = await one(
          c,
          `SELECT certificate_number AS "certificateNumber",graduated_on::text AS "graduatedOn",status,payload->>'studentName' AS "studentName",
            payload->>'courseName' AS "courseName",payload->>'duration' AS duration
           FROM graduations WHERE school_id=$1 AND certificate_number=$2`,
          [school.id, n],
        );
        const p = (await c.query("SELECT payload FROM institution_profiles WHERE school_id=$1", [school.id])).rows[0]?.payload ?? {};
        return { institution: p.name || school.name, found: Boolean(g), certificate: g ?? null };
      });
    },
    graduationCommand(token, s, context, input) {
      v.fields(input, ["operationId", "action", "input"]);
      v.uuid(input.operationId);
      const body = input.input;
      if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "INVALID_INPUT");
      const hash = createHash("sha256").update(JSON.stringify(canonicalAcademic(input))).digest("hex");
      return within(token, s, context, GRADUATORS, async (c, actor, role) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,921))", [s]);
        const old = await one(c, "SELECT * FROM graduation_commands WHERE school_id=$1 AND operation_id=$2", [s, input.operationId]);
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== hash) fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        const today = admissionDay();
        let result;
        if (input.action === "graduate") {
          v.fields(body, ["cohortId", "studentIds", "graduatedOn", "waiveFees", "reason"], ["cohortId", "studentIds", "graduatedOn"]);
          const graduatedOn = civilDay(body.graduatedOn);
          if (graduatedOn > today) fail(400, "GRADUATION_INVALID_DATE");
          if (!Array.isArray(body.studentIds) || !body.studentIds.length || body.studentIds.length > 500) fail(400, "INVALID_INPUT");
          const ids = [...new Set(body.studentIds.map((x) => v.uuid(x)))];
          const waive = body.waiveFees === true;
          const reason = typeof body.reason === "string" ? body.reason.trim() : "";
          if (reason.length > 500) fail(400, "GRADUATION_INVALID_REASON");
          if (waive && role !== "super_admin") fail(403, "GRADUATION_WAIVER_FORBIDDEN");
          if (waive && !reason) fail(400, "GRADUATION_INVALID_REASON");
          const cohort = await cohortFor(c, s, body.cohortId, true);
          const list = new Map((await candidates(c, s, cohort)).map((x) => [x.id, x]));
          const inst = await institution(c, s);
          const prefix = `${inst.abbreviation || "CERT"}-${graduatedOn.slice(0, 4)}`;
          await c.query("INSERT INTO certificate_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING", [s]);
          const graduated = [];
          for (const id of ids) {
            const st = list.get(id);
            if (!st) fail(409, "CLASSROOM_NOT_IN_COHORT");
            if (st.graduationId) fail(409, "GRADUATION_ALREADY");
            if (st.issues.includes("NOT_ENROLLED")) fail(409, "COURSE_ENROLLMENT_INACTIVE");
            if (st.issues.includes("RESULTS_INCOMPLETE")) fail(409, "GRADUATION_RESULTS_INCOMPLETE");
            if (st.issues.includes("FEES_OUTSTANDING") && !waive) fail(409, "GRADUATION_FEES_OUTSTANDING");
          }
          for (const id of ids) {
            const st = list.get(id);
            const n = (await one(c, "UPDATE certificate_heads SET next_number=next_number+1 WHERE school_id=$1 RETURNING (next_number-1)::text AS n", [s])).n;
            const number = `${prefix}-${n.padStart(5, "0")}`,
              gid = randomUUID();
            const payload = {
              studentName: st.name,
              admissionNumber: st.admissionNumber,
              courseName: cohort.courseName,
              duration: cohort.duration,
              cohortName: cohort.name,
              exams: (cohort.exams ?? []).map((e) => ({ name: e.name, weight: e.weight, score: st.results[e.id] ?? null })),
              ...(st.issues.includes("FEES_OUTSTANDING") ? { feesWaived: { balanceMinor: st.balanceMinor, reason } } : {}),
            };
            await c.query(
              `INSERT INTO graduations(school_id,id,student_id,enrollment_id,course_id,cohort_id,certificate_number,graduated_on,final_score,payload,created_by)
               VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
              [s, gid, id, st.enrollmentId, cohort.courseId, cohort.id, number, graduatedOn, st.grade.finalScore, payload, actor],
            );
            await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'student.graduated',$3,$4)", [
              s,
              actor,
              id,
              { graduationId: gid, certificateNumber: number, cohortId: cohort.id, courseId: cohort.courseId, ...(payload.feesWaived ? { feesWaived: payload.feesWaived } : {}) },
            ]);
            await notifyUsers(c, s, await studentUsers(c, s, [id]), {
              kind: "graduated",
              title: "Congratulations, you have graduated!",
              body: `${cohort.courseName} · certificate ${number}`,
              page: "Results",
            });
            graduated.push({ studentId: id, graduationId: gid, certificateNumber: number });
          }
          result = { graduated };
        } else if (input.action === "graduation.revoke") {
          v.fields(body, ["id", "reason"]);
          if (role !== "super_admin") fail(403, "FORBIDDEN");
          const id = v.uuid(body.id);
          const reason = typeof body.reason === "string" ? body.reason.trim() : "";
          if (!reason || reason.length > 500) fail(400, "GRADUATION_INVALID_REASON");
          const g = await one(c, "SELECT * FROM graduations WHERE school_id=$1 AND id=$2 FOR UPDATE", [s, id]);
          if (!g) fail(404, "GRADUATION_NOT_FOUND");
          if (g.status === "revoked") fail(409, "GRADUATION_ALREADY_REVOKED");
          await c.query(
            "UPDATE graduations SET status='revoked',revoked_at=now(),revoked_by=$3,revoke_reason=$4,version=version+1 WHERE school_id=$1 AND id=$2",
            [s, id, actor, reason],
          );
          await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'student.graduation_revoked',$3,$4)", [
            s,
            actor,
            g.student_id,
            { graduationId: id, certificateNumber: g.certificate_number, reason },
          ]);
          result = { id, certificateNumber: g.certificate_number };
        } else fail(400, "GRADUATION_INVALID_COMMAND");
        await c.query("INSERT INTO graduation_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)", [
          s,
          input.operationId,
          actor,
          hash,
          result,
        ]);
        return result;
      });
    },
  };
}

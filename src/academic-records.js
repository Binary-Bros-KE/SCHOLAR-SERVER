import { createHash, randomUUID } from "node:crypto";
import { WEB_CONTEXT, authorizeWebRoles } from "./web-context.js";
import { hashToken } from "./security.js";
import { canonicalAcademic } from "./domain/academics.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
const hash = (x) =>
  createHash("sha256")
    .update(JSON.stringify(canonicalAcademic(x)))
    .digest("hex");
export function createAcademicRecordService(pool, { withSchool }) {
  const within = (token, s, context, write, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        let role,
          studentId = null;
        if (context?.workspace === "student" && !write) {
          if (!context?.[WEB_CONTEXT] || context.legacy) fail(403, "FORBIDDEN");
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
            "SELECT role,scope_ids FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='student' FOR SHARE",
            [s, user.user_id],
          );
          if (a?.role !== "student" || a.scope_ids.length !== 1)
            fail(403, "WORKSPACE_FORBIDDEN");
          studentId = a.scope_ids[0];
          role = "student";
          if (
            !(await one(
              c,
              "SELECT 1 FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted AND payload->>'active'='true'",
              [s, studentId],
            ))
          )
            fail(403, "WORKSPACE_FORBIDDEN");
        } else
          role = await authorizeWebRoles(
            c,
            token,
            s,
            user.user_id,
            m,
            context,
            write
              ? ["super_admin", "registrar"]
              : ["super_admin", "registrar", "academic_admin", "auditor"],
          );
        for (const table of [
          "admission_heads",
          "academic_heads",
          "registration_heads",
          "teaching_heads",
        ]) {
          await c.query(
            `INSERT INTO ${table}(school_id) VALUES($1) ON CONFLICT DO NOTHING`,
            [s],
          );
          await c.query(
            `SELECT revision FROM ${table} WHERE school_id=$1 FOR ${write && table === "admission_heads" ? "UPDATE" : "SHARE"}`,
            [s],
          );
        }
        await c.query(
          "INSERT INTO transcript_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await c.query(
          `SELECT next_number FROM transcript_heads WHERE school_id=$1 FOR ${write ? "UPDATE" : "SHARE"}`,
          [s],
        );
        return work(c, { actor: user.user_id, role, studentId });
      },
      true,
    );
  async function record(c, s, id) {
    v.uuid(id);
    const person = await one(
      c,
      "SELECT payload FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted",
      [s, id],
    );
    if (!person) fail(404, "NOT_FOUND");
    const school = await one(c, "SELECT name FROM schools WHERE id=$1", [s]);
    const courses = (
      await c.query(
        `SELECT cr.id,cr.status,cr.version,cr.registration_id,prog.payload->>'name' AS program,r.status AS program_status,u.payload->>'code' AS unit_code,u.payload->>'name' AS unit,p.id AS period_id,p.payload->>'name' AS period,p.payload->>'startDate' AS period_start,pub.id AS publication_id,pub.version AS publication_version,result.value->>'totalHundredths' AS score
      FROM course_registrations cr JOIN student_program_registrations r ON r.school_id=cr.school_id AND r.id=cr.registration_id AND r.student_id=cr.student_id
      JOIN academic_entities prog ON prog.school_id=r.school_id AND prog.id=r.program_id AND prog.kind='program'
      JOIN academic_entities u ON u.school_id=cr.school_id AND u.id=cr.unit_id AND u.kind='unit'
      JOIN academic_entities p ON p.school_id=cr.school_id AND p.id=cr.period_id AND p.kind='period'
      LEFT JOIN teaching_publications pub ON pub.school_id=cr.school_id AND pub.offering_id=cr.offering_id AND pub.status='published'
      LEFT JOIN LATERAL (SELECT value FROM jsonb_array_elements(pub.payload->'results') WHERE value->>'courseId'=cr.id::text AND value->>'studentId'=cr.student_id::text) result ON true
      WHERE cr.school_id=$1 AND cr.student_id=$2 ORDER BY p.payload->>'startDate',p.id,cr.id LIMIT 1001`,
        [s, id],
      )
    ).rows;
    if (courses.length > 1000) fail(413, "ACADEMIC_RECORD_CONTEXT_LIMIT");
    const snapshot = {
      school: school.name,
      student: {
        id,
        name: person.payload.firstName + " " + person.payload.lastName,
        admissionNumber: person.payload.admissionNumber,
      },
      courses,
    };
    const registered = courses.filter((x) => x.status === "registered");
    if (Buffer.byteLength(JSON.stringify(snapshot)) > 900000)
      fail(413, "ACADEMIC_RECORD_CONTEXT_LIMIT");
    return {
      snapshot,
      fingerprint: hash(snapshot),
      canIssue:
        registered.length > 0 &&
        registered.every((x) => x.publication_id && x.score !== null),
      unpublished: registered.filter((x) => x.score === null).length,
    };
  }
  const scope = (who, id) => {
    if (who.studentId && id && id !== who.studentId) fail(403, "FORBIDDEN");
    return who.studentId ?? id;
  };
  return {
    academicRecord(token, s, context, query = {}) {
      return within(token, s, context, false, async (c, who) => {
        const id = scope(who, query.studentId);
        let students = [],
          next = null;
        if (!id) {
          const after = query.after ? v.uuid(query.after) : null,
            search = String(query.search ?? "").trim();
          if (search.length > 200) fail(400, "INVALID_INPUT");
          const rows = (
            await c.query(
              "SELECT entity_id AS id,payload->>'firstName' AS first_name,payload->>'lastName' AS last_name,payload->>'admissionNumber' AS reference FROM sync_records WHERE school_id=$1 AND entity_type='student' AND NOT deleted AND ($2::uuid IS NULL OR entity_id>$2) AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',payload->>'firstName',payload->>'lastName',payload->>'admissionNumber')))>0) ORDER BY entity_id LIMIT 51",
              [s, after, search],
            )
          ).rows;
          students = rows.slice(0, 50);
          next = rows.length > 50 ? rows[49].id : null;
          return {
            students,
            next,
            record: null,
            transcripts: [],
            canIssue: false,
          };
        }
        const current = await record(c, s, id);
        const rows = (
          await c.query(
            "SELECT t.id,t.number,t.evidence_hash,t.issued_at,r.revoked_at FROM academic_transcripts t LEFT JOIN transcript_revocations r ON r.school_id=t.school_id AND r.transcript_id=t.id WHERE t.school_id=$1 AND t.student_id=$2 ORDER BY t.issued_at DESC,t.id LIMIT 101",
            [s, id],
          )
        ).rows;
        if (rows.length > 100) fail(413, "ACADEMIC_RECORD_CONTEXT_LIMIT");
        const response = {
          students: [],
          next: null,
          record: current,
          transcripts: rows.map((t) => ({
            id: t.id,
            number: t.number,
            issuedAt: t.issued_at,
            revokedAt: t.revoked_at,
            status: t.revoked_at ? "revoked" : "issued",
            sourceCurrent: t.evidence_hash === current.fingerprint,
          })),
          canIssue:
            current.canIssue && ["super_admin", "registrar"].includes(who.role),
        };
        if (Buffer.byteLength(JSON.stringify(response)) > 1048576)
          fail(413, "ACADEMIC_RECORD_CONTEXT_LIMIT");
        return response;
      });
    },
    academicTranscript(token, s, context, id) {
      v.uuid(id);
      return within(token, s, context, false, async (c, who) => {
        const t = await one(
          c,
          "SELECT t.*,r.revoked_at,r.reason AS revocation_reason FROM academic_transcripts t LEFT JOIN transcript_revocations r ON r.school_id=t.school_id AND r.transcript_id=t.id WHERE t.school_id=$1 AND t.id=$2",
          [s, id],
        );
        if (!t) fail(404, "NOT_FOUND");
        scope(who, t.student_id);
        const current = await record(c, s, t.student_id),
          sourceCurrent = t.evidence_hash === current.fingerprint;
        return {
          id: t.id,
          number: t.number,
          issuedAt: t.issued_at,
          status: t.revoked_at ? "revoked" : "issued",
          sourceCurrent,
          canPrint: !t.revoked_at && sourceCurrent,
          snapshot:
            who.role === "student" && (t.revoked_at || !sourceCurrent)
              ? null
              : t.snapshot,
          ...(who.role === "student"
            ? {}
            : { reason: t.reason, revocationReason: t.revocation_reason }),
          canRevoke:
            !t.revoked_at && ["super_admin", "registrar"].includes(who.role),
        };
      });
    },
    academicTranscriptCommand(token, s, context, input) {
      const issue = input?.action === "issue";
      v.fields(
        input,
        issue
          ? ["operationId", "action", "studentId", "fingerprint", "reason"]
          : ["operationId", "action", "transcriptId", "reason"],
      );
      v.uuid(input.operationId);
      v.text(input.reason, 2000);
      if (!["issue", "revoke"].includes(input.action))
        fail(400, "INVALID_INPUT");
      v.uuid(issue ? input.studentId : input.transcriptId);
      if (
        issue &&
        (typeof input.fingerprint !== "string" ||
          !/^[a-f0-9]{64}$/.test(input.fingerprint))
      )
        fail(400, "INVALID_INPUT");
      return within(token, s, context, true, async (c, who) => {
        const requestHash = hash(input),
          old = await one(
            c,
            "SELECT * FROM transcript_commands WHERE school_id=$1 AND operation_id=$2",
            [s, input.operationId],
          );
        if (old) {
          if (old.actor_id !== who.actor || old.request_hash !== requestHash)
            fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        let result;
        if (issue) {
          const count = await one(
            c,
            "SELECT count(*)::text AS value FROM academic_transcripts WHERE school_id=$1 AND student_id=$2",
            [s, input.studentId],
          );
          if (BigInt(count.value) >= 100n)
            fail(413, "ACADEMIC_RECORD_CONTEXT_LIMIT");
          const current = await record(c, s, input.studentId);
          if (current.fingerprint !== input.fingerprint)
            fail(409, "STALE_TRANSCRIPT_RECORD");
          if (!current.canIssue) fail(409, "TRANSCRIPT_RESULTS_INCOMPLETE");
          if (
            await one(
              c,
              "SELECT 1 FROM academic_transcripts t WHERE t.school_id=$1 AND t.student_id=$2 AND t.evidence_hash=$3 AND NOT EXISTS(SELECT 1 FROM transcript_revocations r WHERE r.school_id=t.school_id AND r.transcript_id=t.id)",
              [s, input.studentId, current.fingerprint],
            )
          )
            fail(409, "TRANSCRIPT_ALREADY_ISSUED");
          const n = await one(
            c,
            "UPDATE transcript_heads SET next_number=next_number+1 WHERE school_id=$1 RETURNING (next_number-1)::text AS value,to_char(now() AT TIME ZONE 'Africa/Nairobi','YYYY') AS year",
            [s],
          );
          const id = randomUUID(),
            number = "TRN-" + n.year + "-" + n.value.padStart(6, "0");
          await c.query(
            "INSERT INTO academic_transcripts(school_id,id,student_id,number,evidence_hash,snapshot,reason,issued_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
            [
              s,
              id,
              input.studentId,
              number,
              current.fingerprint,
              current.snapshot,
              input.reason.trim(),
              who.actor,
            ],
          );
          result = { id, number, status: "issued" };
        } else {
          const t = await one(
            c,
            "SELECT id,number FROM academic_transcripts WHERE school_id=$1 AND id=$2",
            [s, input.transcriptId],
          );
          if (!t) fail(404, "NOT_FOUND");
          if (
            await one(
              c,
              "SELECT 1 FROM transcript_revocations WHERE school_id=$1 AND transcript_id=$2",
              [s, t.id],
            )
          )
            fail(409, "TRANSCRIPT_REVOKED");
          await c.query(
            "INSERT INTO transcript_revocations(school_id,transcript_id,reason,revoked_by) VALUES($1,$2,$3,$4)",
            [s, t.id, input.reason.trim(), who.actor],
          );
          result = { id: t.id, number: t.number, status: "revoked" };
        }
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
          [
            s,
            who.actor,
            "transcript." + input.action,
            result.id,
            { number: result.number, reason: input.reason.trim() },
          ],
        );
        await c.query(
          "INSERT INTO transcript_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, input.operationId, who.actor, requestHash, result],
        );
        return result;
      });
    },
  };
}

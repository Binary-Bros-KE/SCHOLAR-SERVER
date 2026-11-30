import { createHash } from "node:crypto";
import { authorizeWebRoles } from "./web-context.js";
import {
  canonicalAcademic,
  validateAcademicCatalog,
} from "./domain/academics.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
const hash = (value) =>
  createHash("sha256")
    .update(JSON.stringify(canonicalAcademic(value)))
    .digest("hex");
const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
async function period(c, s, id) {
  v.uuid(id);
  const row = await one(
    c,
    "SELECT id,version,payload FROM academic_entities WHERE school_id=$1 AND id=$2 AND kind='period'",
    [s, id],
  );
  if (!row) fail(404, "NOT_FOUND");
  return row;
}
async function evidence(c, s, registrationId, periodRow) {
  const r = await one(
    c,
    "SELECT r.id,r.student_id,r.status,r.version,st.payload->>'firstName' AS first_name,st.payload->>'lastName' AS last_name,st.payload->>'admissionNumber' AS reference,st.payload->>'active' AS active,p.payload->>'name' AS program FROM student_program_registrations r JOIN sync_records st ON st.school_id=r.school_id AND st.entity_type='student' AND st.entity_id=r.student_id AND NOT st.deleted JOIN academic_entities p ON p.school_id=r.school_id AND p.id=r.program_id AND p.kind='program' WHERE r.school_id=$1 AND r.id=$2",
    [s, registrationId],
  );
  if (!r) fail(404, "NOT_FOUND");
  const courses = (
    await c.query(
      `SELECT cr.id,cr.status,cr.version,u.payload->>'name' AS unit,cr.offering_id,pub.id AS publication_id,pub.version AS publication_version,result.value->>'totalHundredths' AS score
      FROM course_registrations cr JOIN academic_entities u ON u.school_id=cr.school_id AND u.id=cr.unit_id AND u.kind='unit'
      LEFT JOIN teaching_publications pub ON pub.school_id=cr.school_id AND pub.offering_id=cr.offering_id AND pub.status='published'
      LEFT JOIN LATERAL (SELECT value FROM jsonb_array_elements(pub.payload->'results') WHERE value->>'courseId'=cr.id::text AND value->>'studentId'=cr.student_id::text) result ON true
      WHERE cr.school_id=$1 AND cr.registration_id=$2 AND cr.period_id=$3 ORDER BY cr.id LIMIT 201`,
      [s, registrationId, periodRow.id],
    )
  ).rows;
  if (courses.length > 200) fail(413, "PROGRESSION_CONTEXT_LIMIT");
  const current = courses.filter((x) => x.status === "registered");
  const ready =
    ["open", "closed"].includes(periodRow.payload.status) &&
    r.status === "active" &&
    r.active === "true" &&
    current.length > 0 &&
    current.every((x) => x.publication_id && x.score !== null);
  const snapshot = { registration: r, period: periodRow, courses };
  const fingerprint = hash({
    ...snapshot,
    period: {
      id: periodRow.id,
      name: periodRow.payload.name,
      yearId: periodRow.payload.yearId,
      startDate: periodRow.payload.startDate,
      endDate: periodRow.payload.endDate,
    },
  });
  const decision = await one(
    c,
    "SELECT version,decision,reason,evidence_hash,decided_at FROM progression_decisions WHERE school_id=$1 AND registration_id=$2 AND period_id=$3",
    [s, registrationId, periodRow.id],
  );
  return {
    id: r.id,
    name: r.first_name + " " + r.last_name,
    reference: r.reference,
    program: r.program,
    status: r.status,
    active: r.active === "true",
    courses,
    ready,
    fingerprint,
    decision: decision
      ? {
          version: decision.version,
          decision: decision.decision,
          reason: decision.reason,
          decidedAt: decision.decided_at,
          current: decision.evidence_hash === fingerprint,
        }
      : null,
    snapshot,
  };
}
export async function progressionClosureEvidence(c, s, id) {
  const p = await period(c, s, id);
  const children = (
    await c.query(
      "SELECT id,kind,version,payload->>'name' AS name,payload->>'status' AS status FROM academic_entities WHERE school_id=$1 AND ((kind='offering' AND payload->>'periodId'=$2::text) OR (kind='intake' AND payload->>'entryPeriodId'=$2::text)) ORDER BY id LIMIT 2001",
      [s, id],
    )
  ).rows;
  if (children.length > 2000) fail(413, "PROGRESSION_CONTEXT_LIMIT");
  const ids = (
    await c.query(
      "SELECT DISTINCT r.id FROM student_program_registrations r JOIN course_registrations cr ON cr.school_id=r.school_id AND cr.registration_id=r.id JOIN sync_records st ON st.school_id=r.school_id AND st.entity_type='student' AND st.entity_id=r.student_id AND NOT st.deleted WHERE r.school_id=$1 AND cr.period_id=$2 AND cr.status='registered' AND r.status='active' AND st.payload->>'active'='true' ORDER BY r.id LIMIT 1001",
      [s, id],
    )
  ).rows;
  if (ids.length > 1000) fail(413, "PROGRESSION_CONTEXT_LIMIT");
  const reviews = [];
  for (const r of ids) {
    const item = await evidence(c, s, r.id, p);
    reviews.push({
      id: r.id,
      fingerprint: item.fingerprint,
      decision: item.decision,
    });
  }
  const blockers = [];
  if (p.payload.status !== "open")
    blockers.push("The semester must be open before it can be closed.");
  const open = children.filter((x) => ["planned", "open"].includes(x.status));
  if (open.length)
    blockers.push(
      open.length +
        " offerings or intakes still need closing in Academic configuration.",
    );
  const pending = reviews.filter((x) => !x.decision?.current);
  if (pending.length)
    blockers.push(
      pending.length +
        " active student programs need a current Registrar decision.",
    );
  return {
    period: {
      id: p.id,
      name: p.payload.name,
      status: p.payload.status,
      version: p.version,
    },
    reviewedPrograms: reviews.length,
    openChildren: open.length,
    blockers,
    ready: blockers.length === 0,
    fingerprint: hash({ p, children, reviews }),
  };
}

export function createProgressionService(pool, { withSchool }) {
  const within = (token, s, context, write, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        const role = await authorizeWebRoles(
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
        // Existing commands acquire these heads in this order. Serialize evidence and decisions with publication/enrollment changes.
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
            `SELECT revision FROM ${table} WHERE school_id=$1 FOR ${table === "admission_heads" && write ? "UPDATE" : "SHARE"}`,
            [s],
          );
        }
        return work(c, user.user_id, role);
      },
      true,
    );
  return {
    progressionClosure(token, s, context, id) {
      return within(token, s, context, false, async (c, actor, role) => {
        if (role !== "super_admin") fail(403, "FORBIDDEN");
        return progressionClosureEvidence(c, s, id);
      });
    },
    progressionClose(token, s, context, input) {
      v.fields(input, ["operationId", "periodId", "fingerprint", "reason"]);
      v.uuid(input.operationId);
      v.uuid(input.periodId);
      v.text(input.reason, 2000);
      if (
        typeof input.fingerprint !== "string" ||
        !/^[a-f0-9]{64}$/.test(input.fingerprint)
      )
        fail(400, "INVALID_INPUT");
      return within(token, s, context, true, async (c, actor, role) => {
        if (role !== "super_admin") fail(403, "FORBIDDEN");
        const requestHash = hash(input),
          old = await one(
            c,
            "SELECT * FROM progression_commands WHERE school_id=$1 AND operation_id=$2",
            [s, input.operationId],
          );
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash)
            fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        const review = await progressionClosureEvidence(c, s, input.periodId);
        if (review.fingerprint !== input.fingerprint)
          fail(409, "STALE_PROGRESSION_REVIEW");
        if (!review.ready) fail(409, "SEMESTER_CLOSE_BLOCKED");
        const records = (
          await c.query(
            "SELECT id,kind,payload FROM academic_entities WHERE school_id=$1 ORDER BY id LIMIT 5001",
            [s],
          )
        ).rows;
        if (records.length > 5000) fail(413, "PROGRESSION_CONTEXT_LIMIT");
        const legacy = (
          await c.query(
            `SELECT entity_type AS "entityType",entity_id AS "entityId",version,payload FROM sync_records WHERE school_id=$1 AND entity_type IN ('academicYear','term','class') AND NOT deleted LIMIT 2001`,
            [s],
          )
        ).rows;
        const employeeDepartments = (
          await c.query(
            "SELECT id,name,active FROM employee_departments WHERE school_id=$1 LIMIT 2001",
            [s],
          )
        ).rows;
        if (legacy.length > 2000 || employeeDepartments.length > 2000)
          fail(413, "PROGRESSION_CONTEXT_LIMIT");
        const finalRecords = records.map((r) =>
          r.id === input.periodId
            ? { ...r, payload: { ...r.payload, status: "closed" } }
            : r,
        );
        try {
          validateAcademicCatalog(finalRecords, {
            legacy,
            employeeDepartments,
          });
        } catch (e) {
          if (e.code?.startsWith("ACADEMIC_")) fail(409, e.code);
          throw e;
        }
        await c.query(
          "UPDATE academic_entities SET payload=jsonb_set(payload,'{status}','\"closed\"'),version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2 AND kind='period'",
          [s, input.periodId],
        );
        await c.query(
          "UPDATE academic_heads SET revision=revision+1 WHERE school_id=$1",
          [s],
        );
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'semester.closed',$3,$4)",
          [s, actor, input.periodId, { reason: input.reason.trim(), review }],
        );
        const result = {
          id: input.periodId,
          status: "closed",
          version: review.period.version + 1,
        };
        await c.query(
          "INSERT INTO progression_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, input.operationId, actor, requestHash, result],
        );
        return result;
      });
    },
    progressionReview(token, s, context, query = {}) {
      return within(token, s, context, false, async (c, actor, role) => {
        const periods = (
          await c.query(
            "SELECT id,version,payload FROM academic_entities WHERE school_id=$1 AND kind='period' ORDER BY payload->>'startDate' DESC,id LIMIT 201",
            [s],
          )
        ).rows;
        if (periods.length > 200) fail(413, "PROGRESSION_CONTEXT_LIMIT");
        const p = query.periodId
          ? await period(c, s, query.periodId)
          : periods[0];
        const after = query.after ? v.uuid(query.after) : null,
          search = String(query.search ?? "").trim();
        if (search.length > 200) fail(400, "INVALID_INPUT");
        if (!p)
          return {
            periods: [],
            period: null,
            records: [],
            next: null,
            canDecide: ["super_admin", "registrar"].includes(role),
            canClose: role === "super_admin",
          };
        const rows = (
          await c.query(
            `SELECT DISTINCT r.id FROM student_program_registrations r JOIN course_registrations cr ON cr.school_id=r.school_id AND cr.registration_id=r.id JOIN sync_records st ON st.school_id=r.school_id AND st.entity_type='student' AND st.entity_id=r.student_id AND NOT st.deleted WHERE r.school_id=$1 AND cr.period_id=$2 AND ($3::uuid IS NULL OR r.id>$3) AND ($4='' OR position(lower($4) IN lower(concat_ws(' ',st.payload->>'firstName',st.payload->>'lastName',st.payload->>'admissionNumber')))>0) ORDER BY r.id LIMIT 26`,
            [s, p.id, after, search],
          )
        ).rows;
        const records = [];
        for (const row of rows.slice(0, 25)) {
          const { snapshot, ...item } = await evidence(c, s, row.id, p);
          records.push(item);
        }
        const response = {
          periods: periods.map((x) => ({
            id: x.id,
            name: x.payload.name,
            status: x.payload.status,
          })),
          period: { id: p.id, name: p.payload.name, status: p.payload.status },
          records,
          next: rows.length > 25 ? rows[24].id : null,
          canDecide: ["super_admin", "registrar"].includes(role),
          canClose: role === "super_admin",
        };
        if (Buffer.byteLength(JSON.stringify(response)) > 1048576)
          fail(413, "PROGRESSION_CONTEXT_LIMIT");
        return response;
      });
    },
    progressionCommand(token, s, context, input) {
      v.fields(input, [
        "operationId",
        "registrationId",
        "periodId",
        "version",
        "fingerprint",
        "decision",
        "reason",
      ]);
      v.uuid(input.operationId);
      v.uuid(input.registrationId);
      v.uuid(input.periodId);
      v.text(input.reason, 2000);
      if (
        !Number.isSafeInteger(input.version) ||
        input.version < 0 ||
        !["progress", "hold"].includes(input.decision) ||
        typeof input.fingerprint !== "string" ||
        !/^[a-f0-9]{64}$/.test(input.fingerprint)
      )
        fail(400, "INVALID_INPUT");
      return within(token, s, context, true, async (c, actor) => {
        const requestHash = hash(input),
          old = await one(
            c,
            "SELECT * FROM progression_commands WHERE school_id=$1 AND operation_id=$2",
            [s, input.operationId],
          );
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash)
            fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        const p = await period(c, s, input.periodId),
          item = await evidence(c, s, input.registrationId, p);
        if (!item.courses.length) fail(409, "PROGRESSION_NO_ENROLLMENT");
        if (
          (item.decision?.version ?? 0) !== input.version ||
          item.fingerprint !== input.fingerprint
        )
          fail(409, "STALE_PROGRESSION_REVIEW");
        if (input.decision === "progress" && !item.ready)
          fail(409, "PROGRESSION_RESULTS_INCOMPLETE");
        const result = await one(
          c,
          `INSERT INTO progression_decisions(school_id,registration_id,period_id,decision,reason,evidence_hash,evidence,decided_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(school_id,registration_id,period_id) DO UPDATE SET version=progression_decisions.version+1,decision=$4,reason=$5,evidence_hash=$6,evidence=$7,decided_by=$8,decided_at=now() RETURNING version,decision`,
          [
            s,
            input.registrationId,
            input.periodId,
            input.decision,
            input.reason.trim(),
            item.fingerprint,
            item.snapshot,
            actor,
          ],
        );
        await c.query(
          "INSERT INTO progression_history(school_id,registration_id,period_id,version,decision,reason,evidence_hash,evidence,decided_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [
            s,
            input.registrationId,
            input.periodId,
            result.version,
            input.decision,
            input.reason.trim(),
            item.fingerprint,
            item.snapshot,
            actor,
          ],
        );
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'progression.decided',$3,$4)",
          [
            s,
            actor,
            input.registrationId,
            {
              periodId: input.periodId,
              decision: input.decision,
              version: result.version,
              reason: input.reason.trim(),
              before: item.decision,
            },
          ],
        );
        await c.query(
          "INSERT INTO progression_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, input.operationId, actor, requestHash, result],
        );
        return result;
      });
    },
  };
}

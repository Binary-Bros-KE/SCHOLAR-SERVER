import { createHash } from "node:crypto";
import { authorizeWebRoles } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { evaluateCompletion } from "./domain/completion.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
const hash = (x) =>
  createHash("sha256")
    .update(JSON.stringify(canonicalAcademic(x)))
    .digest("hex");
export function createCompletionService(pool, { withSchool }) {
  const within = (token, s, context, mode, work) =>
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
          mode === "assign"
            ? ["super_admin", "academic_admin"]
            : mode === "decide"
              ? ["super_admin", "registrar"]
              : ["super_admin", "registrar", "academic_admin", "auditor"],
        );
        // Follow the existing publication/registration lock order. Grading writes never acquire earlier heads.
        for (const table of [
          "admission_heads",
          "academic_heads",
          "registration_heads",
          "teaching_heads",
          "grading_heads",
          "completion_heads",
        ]) {
          await c.query(
            `INSERT INTO ${table}(school_id) VALUES($1) ON CONFLICT DO NOTHING`,
            [s],
          );
          await c.query(
            `SELECT revision FROM ${table} WHERE school_id=$1 FOR ${table === "completion_heads" && mode !== "read" ? "UPDATE" : "SHARE"}`,
            [s],
          );
        }
        return work(c, user.user_id, role);
      },
      true,
    );
  async function evidence(c, s, id) {
    const registration = await one(
      c,
      "SELECT r.id,r.student_id,r.curriculum_id,r.program_id,r.version,r.status,st.payload AS student,st.version AS student_version,st.deleted AS student_deleted,p.payload->>'name' AS program FROM student_program_registrations r JOIN sync_records st ON st.school_id=r.school_id AND st.entity_type='student' AND st.entity_id=r.student_id JOIN academic_entities p ON p.school_id=r.school_id AND p.id=r.program_id AND p.kind='program' WHERE r.school_id=$1 AND r.id=$2",
      [s, id],
    );
    if (!registration) fail(404, "NOT_FOUND");
    const curriculum = await one(
      c,
      "SELECT id,version,payload FROM academic_entities WHERE school_id=$1 AND id=$2 AND kind='curriculum'",
      [s, registration.curriculum_id],
    );
    if (!curriculum) fail(409, "COMPLETION_CONTEXT_UNAVAILABLE");
    const assignment = await one(
      c,
      "SELECT a.curriculum_id,a.policy_id,a.version,p.payload,p.status FROM curriculum_grading_assignments a JOIN grading_policies p ON p.school_id=a.school_id AND p.id=a.policy_id WHERE a.school_id=$1 AND a.curriculum_id=$2",
      [s, curriculum.id],
    );
    const courses = (
      await c.query(
        `SELECT cr.id,cr.unit_id,cr.period_id,cr.status,cr.version,pub.id AS publication_id,pub.version AS publication_version,result.value->>'totalHundredths' AS score
   FROM course_registrations cr LEFT JOIN teaching_publications pub ON pub.school_id=cr.school_id AND pub.offering_id=cr.offering_id AND pub.status='published'
   LEFT JOIN LATERAL (SELECT value FROM jsonb_array_elements(pub.payload->'results') WHERE value->>'courseId'=cr.id::text AND value->>'studentId'=cr.student_id::text) result ON true
   WHERE cr.school_id=$1 AND cr.registration_id=$2 AND cr.student_id=$3 ORDER BY cr.id LIMIT 1001`,
        [s, id, registration.student_id],
      )
    ).rows;
    const prior = (
      await c.query(
        "SELECT id,unit_id,version,valid FROM student_prior_learning WHERE school_id=$1 AND registration_id=$2 ORDER BY id LIMIT 1001",
        [s, id],
      )
    ).rows;
    if (courses.length > 1000 || prior.length > 1000)
      fail(413, "COMPLETION_CONTEXT_LIMIT");
    const unitCatalog = (
      await c.query(
        "SELECT id,payload->>'code' AS code,payload->>'name' AS name FROM academic_entities WHERE school_id=$1 AND kind='unit' AND id=ANY($2::uuid[]) ORDER BY id",
        [s, curriculum.payload.units.map((u) => u.unitId)],
      )
    ).rows;
    const units = curriculum.payload.units.map((u) => ({
      ...u,
      name: unitCatalog.find((x) => x.id === u.unitId)?.name ?? u.unitId,
    }));
    const evaluation = assignment
      ? evaluateCompletion(
          { ...curriculum.payload, units },
          assignment.payload,
          courses,
          prior,
        )
      : {
          units: [],
          earnedCreditsHundredths: "0",
          gpaHundredths: null,
          blockers: [
            "No published grading policy is assigned to this curriculum.",
          ],
          flags: [],
          ready: false,
        };
    if (
      registration.status !== "active" ||
      registration.student_deleted ||
      registration.student.active !== true
    )
      evaluation.blockers.push(
        "The student and program registration must be active.",
      );
    if (
      curriculum.payload.programId !== registration.program_id ||
      curriculum.payload.status !== "published"
    )
      evaluation.blockers.push("A published matching curriculum is required.");
    evaluation.ready =
      evaluation.blockers.length === 0 && evaluation.flags.length === 0;
    const source = {
      registration,
      curriculum,
      assignment,
      courses,
      prior,
      unitCatalog,
    };
    const fingerprint = hash(source);
    const decision = await one(
      c,
      "SELECT version,decision,reason,evidence_hash,decided_at FROM completion_decisions WHERE school_id=$1 AND registration_id=$2",
      [s, id],
    );
    const history = (
      await c.query(
        "SELECT version,decision,reason,decided_at FROM completion_history WHERE school_id=$1 AND registration_id=$2 ORDER BY version DESC LIMIT 201",
        [s, id],
      )
    ).rows;
    if (history.length > 200) fail(413, "COMPLETION_CONTEXT_LIMIT");
    // Project only academic identity fields to the browser, not the entire student payload.
    const response = {
      id,
      name:
        registration.student.firstName + " " + registration.student.lastName,
      reference: registration.student.admissionNumber,
      program: registration.program,
      status: registration.status,
      curriculum: { id: curriculum.id, name: curriculum.payload.name },
      policy: assignment
        ? {
            id: assignment.policy_id,
            name: assignment.payload.name,
            version: assignment.version,
          }
        : null,
      ...evaluation,
      history,
      fingerprint,
      decision: decision
        ? {
            version: decision.version,
            decision: decision.decision,
            reason: decision.reason,
            decidedAt: decision.decided_at,
            sourceCurrent: decision.evidence_hash === fingerprint,
          }
        : null,
    };
    if (
      Buffer.byteLength(JSON.stringify(source)) > 850000 ||
      Buffer.byteLength(JSON.stringify(response)) > 1048576
    )
      fail(413, "COMPLETION_CONTEXT_LIMIT");
    return { response, source };
  }
  return {
    completionCatalog(token, s, context) {
      return within(token, s, context, "read", async (c, actor, role) => {
        const curricula = (
          await c.query(
            "SELECT e.id,e.payload->>'name' AS name,e.payload->>'status' AS status,e.payload->>'versionNumber' AS curriculum_version,a.policy_id,a.version AS assignment_version FROM academic_entities e LEFT JOIN curriculum_grading_assignments a ON a.school_id=e.school_id AND a.curriculum_id=e.id WHERE e.school_id=$1 AND e.kind='curriculum' ORDER BY e.id LIMIT 501",
            [s],
          )
        ).rows;
        const policies = (
          await c.query(
            "SELECT id,payload->>'name' AS name,version FROM grading_policies WHERE school_id=$1 AND status='published' ORDER BY id LIMIT 201",
            [s],
          )
        ).rows;
        if (curricula.length > 500 || policies.length > 200)
          fail(413, "COMPLETION_CONTEXT_LIMIT");
        return {
          curricula,
          policies,
          canAssign: ["super_admin", "academic_admin"].includes(role),
          canDecide: ["super_admin", "registrar"].includes(role),
        };
      });
    },
    completionReview(token, s, context, query = {}) {
      return within(token, s, context, "read", async (c, actor, role) => {
        if (query.registrationId) {
          v.uuid(query.registrationId);
          return {
            ...(await evidence(c, s, query.registrationId)).response,
            canDecide: ["super_admin", "registrar"].includes(role),
          };
        }
        const search = String(query.search ?? "").trim();
        if (search.length > 200) fail(400, "INVALID_INPUT");
        const after = query.after ? v.uuid(query.after) : null;
        const rows = (
          await c.query(
            "SELECT r.id,st.payload->>'firstName' AS first_name,st.payload->>'lastName' AS last_name,st.payload->>'admissionNumber' AS reference,p.payload->>'name' AS program,r.status FROM student_program_registrations r JOIN sync_records st ON st.school_id=r.school_id AND st.entity_type='student' AND st.entity_id=r.student_id AND NOT st.deleted JOIN academic_entities p ON p.school_id=r.school_id AND p.id=r.program_id AND p.kind='program' WHERE r.school_id=$1 AND ($2::uuid IS NULL OR r.id>$2) AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',st.payload->>'firstName',st.payload->>'lastName',st.payload->>'admissionNumber')))>0) ORDER BY r.id LIMIT 26",
            [s, after, search],
          )
        ).rows;
        return {
          records: rows.slice(0, 25),
          next: rows.length > 25 ? rows[24].id : null,
        };
      });
    },
    completionCommand(token, s, context, input) {
      const assign = input?.action === "assign";
      v.fields(
        input,
        assign
          ? [
              "operationId",
              "action",
              "curriculumId",
              "policyId",
              "version",
              "reason",
            ]
          : [
              "operationId",
              "action",
              "registrationId",
              "version",
              "fingerprint",
              "decision",
              "reason",
            ],
      );
      v.uuid(input.operationId);
      const reason = v.text(input.reason, 2000);
      if (!Number.isSafeInteger(input.version) || input.version < 0)
        fail(400, "INVALID_INPUT");
      if (assign) {
        v.uuid(input.curriculumId);
        v.uuid(input.policyId);
      } else {
        v.uuid(input.registrationId);
        if (
          input.action !== "decide" ||
          !["approve", "hold"].includes(input.decision) ||
          typeof input.fingerprint !== "string" ||
          !/^[a-f0-9]{64}$/.test(input.fingerprint ?? "")
        )
          fail(400, "INVALID_INPUT");
      }
      return within(
        token,
        s,
        context,
        assign ? "assign" : "decide",
        async (c, actor) => {
          const requestHash = hash(input),
            receipt = await one(
              c,
              "SELECT * FROM completion_commands WHERE school_id=$1 AND operation_id=$2",
              [s, input.operationId],
            );
          if (receipt) {
            if (
              receipt.actor_id !== actor ||
              receipt.request_hash !== requestHash
            )
              fail(409, "OPERATION_REUSED");
            return { ...receipt.response, replayed: true };
          }
          let result;
          if (assign) {
            const curriculum = await one(
              c,
              "SELECT payload FROM academic_entities WHERE school_id=$1 AND id=$2 AND kind='curriculum'",
              [s, input.curriculumId],
            );
            const policy = await one(
              c,
              "SELECT 1 FROM grading_policies WHERE school_id=$1 AND id=$2 AND status='published'",
              [s, input.policyId],
            );
            if (!curriculum || !policy) fail(404, "NOT_FOUND");
            if (curriculum.payload.status !== "published")
              fail(409, "COMPLETION_CURRICULUM_NOT_PUBLISHED");
            const old = await one(
              c,
              "SELECT version,policy_id FROM curriculum_grading_assignments WHERE school_id=$1 AND curriculum_id=$2",
              [s, input.curriculumId],
            );
            if ((old?.version ?? 0) !== input.version)
              fail(409, "STALE_COMPLETION_REVIEW");
            if ((old?.version ?? 0) >= 200)
              fail(413, "COMPLETION_CONTEXT_LIMIT");
            if (old?.policy_id === input.policyId)
              fail(409, "COMPLETION_POLICY_ALREADY_ASSIGNED");
            result = await one(
              c,
              "INSERT INTO curriculum_grading_assignments(school_id,curriculum_id,policy_id,assigned_by,reason) VALUES($1,$2,$3,$4,$5) ON CONFLICT(school_id,curriculum_id) DO UPDATE SET version=curriculum_grading_assignments.version+1,policy_id=$3,assigned_by=$4,assigned_at=now(),reason=$5 RETURNING curriculum_id,policy_id,version",
              [s, input.curriculumId, input.policyId, actor, reason],
            );
            await c.query(
              "INSERT INTO curriculum_grading_history(school_id,curriculum_id,policy_id,version,assigned_by,reason) VALUES($1,$2,$3,$4,$5,$6)",
              [
                s,
                input.curriculumId,
                input.policyId,
                result.version,
                actor,
                reason,
              ],
            );
          } else {
            const item = await evidence(c, s, input.registrationId);
            if (
              (item.response.decision?.version ?? 0) !== input.version ||
              item.response.fingerprint !== input.fingerprint
            )
              fail(409, "STALE_COMPLETION_REVIEW");
            if (input.decision === "approve" && !item.response.ready)
              fail(409, "COMPLETION_NOT_READY");
            if ((item.response.decision?.version ?? 0) >= 200)
              fail(413, "COMPLETION_CONTEXT_LIMIT");
            result = await one(
              c,
              "INSERT INTO completion_decisions(school_id,registration_id,decision,reason,evidence_hash,evidence,decided_by) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(school_id,registration_id) DO UPDATE SET version=completion_decisions.version+1,decision=$3,reason=$4,evidence_hash=$5,evidence=$6,decided_by=$7,decided_at=now() RETURNING registration_id,decision,version",
              [
                s,
                input.registrationId,
                input.decision,
                reason,
                item.response.fingerprint,
                item.source,
                actor,
              ],
            );
            await c.query(
              "INSERT INTO completion_history(school_id,registration_id,version,decision,reason,evidence_hash,evidence,decided_by,decided_at) SELECT school_id,registration_id,version,decision,reason,evidence_hash,evidence,decided_by,decided_at FROM completion_decisions WHERE school_id=$1 AND registration_id=$2",
              [s, input.registrationId],
            );
          }
          await c.query(
            "UPDATE completion_heads SET revision=revision+1 WHERE school_id=$1",
            [s],
          );
          await c.query(
            "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
            [
              s,
              actor,
              "completion." + input.action,
              assign ? input.curriculumId : input.registrationId,
              { ...result, reason, policyId: assign ? input.policyId : null },
            ],
          );
          await c.query(
            "INSERT INTO completion_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
            [s, input.operationId, actor, requestHash, result],
          );
          return result;
        },
      );
    },
  };
}

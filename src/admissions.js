import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { hashToken } from "./security.js";
import { WEB_CONTEXT, authorizeWebRoles } from "./web-context.js";
import {
  admissionDay,
  applicationDraft,
  admissionPolicy,
  admissionTransition,
  admissionReason,
  applicantMatchKey,
} from "./domain/admissions.js";
import { canonicalAcademic } from "./domain/academics.js";

export function createAdmissionService(pool, { withSchool }) {
  const within = (token, school, context, work) =>
    withSchool(
      token,
      school,
      false,
      async (c, actor, m) => {
        if (context?.[WEB_CONTEXT]) {
          const role = await authorizeWebRoles(
            c,
            token,
            school,
            actor.user_id,
            m,
            context,
            ["super_admin", "registrar"],
          );
          return work(c, actor.user_id, role === "super_admin");
        }
        let superAdmin =
          m.role === "owner" && m.legacy_access && !context?.workspace;
        if (!superAdmin) {
          if (context?.workspace !== "admin")
            fail(403, "ADMIN_CONTEXT_REQUIRED");
          v.uuid(context.deviceId);
          v.token(context.deviceToken);
          const roles = (
            await c.query(
              "SELECT a.role FROM workspace_assignments a JOIN devices d ON d.school_id=a.school_id AND d.user_id=a.user_id WHERE a.school_id=$1 AND a.user_id=$2 AND a.workspace='admin' AND a.role IN ('super_admin','registrar') AND d.workspace='admin' AND d.id=$3 AND d.token_hash=$4 AND d.revoked_at IS NULL",
              [
                school,
                actor.user_id,
                context.deviceId,
                hashToken(context.deviceToken),
              ],
            )
          ).rows;
          if (!roles.length) fail(403, "FORBIDDEN");
          superAdmin = roles.some((r) => r.role === "super_admin");
        }
        return work(c, actor.user_id, superAdmin);
      },
      true,
    );
  const checked = (fn) => {
    try {
      return fn();
    } catch (e) {
      if (e.message.startsWith("ADMISSION_")) fail(400, e.message);
      throw e;
    }
  };
  const head = async (c, s, write) => {
    await c.query(
      "INSERT INTO admission_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
      [s],
    );
    return (
      await c.query(
        "SELECT revision::text FROM admission_heads WHERE school_id=$1 " +
          (write ? "FOR UPDATE" : "FOR SHARE"),
        [s],
      )
    ).rows[0].revision;
  };
  const get = async (c, s, id) =>
    (
      await c.query(
        "SELECT id,version,payload FROM admission_applications WHERE school_id=$1 AND id=$2",
        [s, id],
      )
    ).rows[0];
  const academics = async (c, s) =>
    (
      await c.query(
        "SELECT id,kind,payload FROM academic_entities WHERE school_id=$1 AND kind IN ('intake','cohort','program','curriculum','campus','period','year') ORDER BY id LIMIT 2001",
        [s],
      )
    ).rows;
  function eligible(records, p, open = true) {
    const ref = (id, kind) =>
      records.find((r) => r.id === id && r.kind === kind)?.payload;
    const intake = ref(p.intakeId, "intake");
    if (!intake || (open && intake.status !== "open"))
      fail(409, "ADMISSION_INTAKE_NOT_OPEN");
    if (
      open &&
      (ref(intake.programId, "program")?.status !== "active" ||
        ref(intake.curriculumId, "curriculum")?.status !== "published" ||
        ref(intake.campusId, "campus")?.status !== "active")
    )
      fail(409, "ADMISSION_INTAKE_UNAVAILABLE");
    if (open) {
      const today = admissionDay();
      if (
        (intake.admissionsOpen && today < intake.admissionsOpen) ||
        (intake.admissionsClose && today > intake.admissionsClose)
      )
        fail(409, "ADMISSION_WINDOW_CLOSED");
      const period = ref(intake.entryPeriodId, "period");
      if (
        period?.status === "closed" ||
        ref(period?.yearId, "year")?.status === "closed"
      )
        fail(409, "ADMISSION_INTAKE_UNAVAILABLE");
    }
    if (
      p.academicSnapshot &&
      (p.academicSnapshot.programId !== intake.programId ||
        p.academicSnapshot.curriculumId !== intake.curriculumId ||
        p.academicSnapshot.campusId !== intake.campusId ||
        p.academicSnapshot.entryPeriodId !== intake.entryPeriodId)
    )
      fail(409, "ADMISSION_INTAKE_CHANGED");
    if (p.cohortId) {
      const cohort = ref(p.cohortId, "cohort");
      if (
        !cohort ||
        cohort.intakeId !== p.intakeId ||
        cohort.status !== "active"
      )
        fail(409, "ADMISSION_INVALID_COHORT");
    }
    return intake;
  }
  async function duplicates(c, s, p, id) {
    const students = (
      await c.query(
        "SELECT entity_id AS id,payload FROM sync_records WHERE school_id=$1 AND entity_type='student' AND NOT deleted",
        [s],
      )
    ).rows;
    const apps = (
      await c.query(
        "SELECT id,payload FROM admission_applications WHERE school_id=$1 AND id<>$2 AND payload->>'state' NOT IN ('withdrawn','rejected','declined','expired','deferred')",
        [s, id],
      )
    ).rows;
    const matches = (q) =>
      applicantMatchKey(q) === applicantMatchKey(p) ||
      (p.email && q.email === p.email);
    return [
      ...students
        .filter((r) => matches(r.payload))
        .map((r) => ({
          id: r.id,
          type: "student",
          name: r.payload.firstName + " " + r.payload.lastName,
          admissionNumber: r.payload.admissionNumber,
        })),
      ...apps
        .filter((r) => matches(r.payload))
        .map((r) => ({
          id: r.id,
          type: "application",
          name: r.payload.firstName + " " + r.payload.lastName,
          state: r.payload.state,
        })),
    ];
  }
  return {
    async admissionDirectory(token, s, context, query = {}) {
      return within(token, s, context, async (c) => {
        const revision = await head(c, s, false);
        if (query.revision && query.revision !== revision)
          fail(409, "ADMISSION_CATALOG_CHANGED");
        if (query.after) v.uuid(query.after);
        const rows = (
          await c.query(
            "SELECT id,version,payload FROM admission_applications WHERE school_id=$1 AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 51",
            [s, query.after ?? null],
          )
        ).rows;
        const records = [];
        let bytes = 0;
        for (const row of rows.slice(0, 50)) {
          const size = Buffer.byteLength(JSON.stringify(row));
          if (records.length && bytes + size > 600000) break;
          records.push(row);
          bytes += size;
        }
        const result = {
          records,
          revision,
          next: rows.length > records.length ? records.at(-1).id : null,
        };
        if (!query.after) {
          result.academics = await academics(c, s);
          if (result.academics.length > 2000)
            fail(413, "ADMISSION_CONTEXT_LIMIT");
          result.policies = (
            await c.query(
              'SELECT intake_id AS "intakeId",version,payload FROM admission_policies WHERE school_id=$1',
              [s],
            )
          ).rows;
        }
        if (Buffer.byteLength(JSON.stringify(result)) > 950000)
          fail(413, "ADMISSION_PAGE_TOO_LARGE");
        return result;
      });
    },
    async admissionDuplicates(token, s, context, id) {
      v.uuid(id);
      return within(token, s, context, async (c) => {
        const p = (await get(c, s, id))?.payload;
        if (!p) fail(404, "NOT_FOUND");
        return { candidates: await duplicates(c, s, p, id) };
      });
    },
    async admissionCommand(token, s, context, request) {
      v.fields(request, ["operationId", "subjectId", "action", "input"]);
      v.uuid(request.operationId);
      v.uuid(request.subjectId);
      return within(token, s, context, async (c, actor, superAdmin) => {
        await head(c, s, true);
        const hash = createHash("sha256")
          .update(JSON.stringify(canonicalAcademic(request)))
          .digest("hex");
        const receipt = (
          await c.query(
            "SELECT actor_id,request_hash,response FROM admission_commands WHERE school_id=$1 AND operation_id=$2",
            [s, request.operationId],
          )
        ).rows[0];
        if (receipt) {
          if (receipt.actor_id !== actor || receipt.request_hash !== hash)
            fail(409, "OPERATION_REUSED");
          return receipt.response;
        }
        const { subjectId: id, action, input } = request;
        let record;
        // Same lock order as academic changes: catalog before sync head.
        await c.query(
          "SELECT revision FROM academic_heads WHERE school_id=$1 FOR SHARE",
          [s],
        );
        const structure = await academics(c, s);
        if (structure.length > 2000) fail(413, "ADMISSION_CONTEXT_LIMIT");
        if (action === "policy") {
          if (!superAdmin) fail(403, "FORBIDDEN");
          v.fields(input, ["version", "documents"]);
          if (!structure.some((r) => r.id === id && r.kind === "intake"))
            fail(404, "NOT_FOUND");
          const old = (
            await c.query(
              "SELECT version FROM admission_policies WHERE school_id=$1 AND intake_id=$2",
              [s, id],
            )
          ).rows[0];
          if (input.version !== (old?.version ?? 0))
            fail(409, "STALE_ADMISSION_RECORD");
          const payload = checked(() =>
            admissionPolicy({ documents: input.documents }),
          );
          await c.query(
            "INSERT INTO admission_policies(school_id,intake_id,payload) VALUES($1,$2,$3) ON CONFLICT(school_id,intake_id) DO UPDATE SET payload=$3,version=admission_policies.version+1",
            [s, id, payload],
          );
          record = { id, version: (old?.version ?? 0) + 1, payload };
        } else {
          const old = await get(c, s, id);
          let p;
          if (action === "create") {
            v.fields(input, ["applicant", "initialState"], ["applicant"]);
            if (
              input.initialState !== undefined &&
              !["draft", "enquiry"].includes(input.initialState)
            )
              fail(400, "ADMISSION_INVALID_STATE");
            if (old) fail(409, "ADMISSION_EXISTS");
            p = checked(() => applicationDraft(input.applicant));
            const intake = eligible(structure, p, false);
            const policy = (
              await c.query(
                "SELECT version,payload FROM admission_policies WHERE school_id=$1 AND intake_id=$2",
                [s, p.intakeId],
              )
            ).rows[0];
            if (!policy) fail(409, "ADMISSION_CHECKLIST_NOT_CONFIGURED");
            p = {
              ...p,
              academicSnapshot: Object.fromEntries(
                ["programId", "curriculumId", "campusId", "entryPeriodId"].map(
                  (k) => [k, intake[k]],
                ),
              ),
              state: input.initialState ?? "draft",
              reference: "APP-" + id,
              policyVersion: policy.version,
              documents: policy.payload.documents.map((d) => ({
                ...d,
                verified: false,
                evidence: null,
              })),
              conditions: [],
              history: [],
              conversion: null,
            };
          } else {
            if (!old) fail(404, "NOT_FOUND");
            if (input.version !== old.version)
              fail(409, "STALE_ADMISSION_RECORD");
            p = structuredClone(old.payload);
            if (p.state === "admitted")
              fail(409, "ADMISSION_ALREADY_CONVERTED");
            if (action === "edit") {
              v.fields(input, ["version", "applicant"]);
              if (
                !["enquiry", "draft", "awaiting_information"].includes(p.state)
              )
                fail(409, "ADMISSION_NOT_EDITABLE");
              const draft = checked(() => applicationDraft(input.applicant));
              if (draft.intakeId !== p.intakeId)
                fail(409, "ADMISSION_USE_DEFERRAL");
              eligible(structure, draft, false);
              Object.assign(p, draft);
            } else if (action === "document") {
              v.fields(input, ["version", "code", "verified", "evidence"]);
              if (
                ![
                  "draft",
                  "submitted",
                  "under_review",
                  "awaiting_information",
                  "offered",
                  "accepted",
                ].includes(p.state)
              )
                fail(409, "ADMISSION_INVALID_TRANSITION");
              const doc = p.documents.find((d) => d.code === input.code);
              if (!doc || typeof input.verified !== "boolean")
                fail(400, "ADMISSION_INVALID_DOCUMENT");
              doc.verified = input.verified;
              doc.evidence = input.verified
                ? v.text(input.evidence, 500)
                : null;
              doc.verifiedBy = input.verified ? actor : null;
              doc.verifiedAt = input.verified ? new Date().toISOString() : null;
            } else if (action === "conditions") {
              v.fields(input, ["version", "conditions"]);
              if (
                !["under_review", "offered", "accepted"].includes(p.state) ||
                !Array.isArray(input.conditions) ||
                input.conditions.length > 20
              )
                fail(400, "ADMISSION_INVALID_CONDITIONS");
              const previous = p.conditions;
              p.conditions = input.conditions.map((q) => {
                v.fields(q, ["text", "satisfied", "evidence"]);
                if (typeof q.satisfied !== "boolean")
                  fail(400, "INVALID_INPUT");
                return {
                  text: v.text(q.text, 500),
                  satisfied: q.satisfied,
                  evidence: q.satisfied ? v.text(q.evidence, 500) : null,
                  reviewedBy: actor,
                };
              });
              if (
                p.state !== "under_review" &&
                (previous.length !== p.conditions.length ||
                  previous.some((q, i) => q.text !== p.conditions[i].text))
              )
                fail(409, "ADMISSION_OFFER_CONDITIONS_LOCKED");
            } else if (action === "transition") {
              v.fields(input, ["version", "state", "reason", "offerExpiresOn"]);
              checked(() => admissionTransition(p.state, input.state));
              if (input.state === "admitted" || input.state === "deferred")
                fail(400, "ADMISSION_USE_EXPLICIT_COMMAND");
              if (["submitted", "offered", "accepted"].includes(input.state))
                eligible(structure, p);
              if (input.state === "offered") {
                const day = v.text(input.offerExpiresOn, 10);
                if (
                  !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
                  !Number.isFinite(Date.parse(day)) ||
                  new Date(day).toISOString().slice(0, 10) !== day ||
                  day < admissionDay()
                )
                  fail(400, "ADMISSION_INVALID_EXPIRY");
                p.offerExpiresOn = day;
              }
              if (
                input.state === "accepted" &&
                (p.offerExpiresOn < admissionDay() ||
                  p.conditions.some((q) => !q.satisfied))
              )
                fail(409, "ADMISSION_OFFER_NOT_SATISFIED");
              if (
                input.state === "expired" &&
                p.offerExpiresOn >= admissionDay()
              )
                fail(409, "ADMISSION_OFFER_NOT_EXPIRED");
              p.state = input.state;
            } else if (action === "defer") {
              v.fields(input, [
                "version",
                "intakeId",
                "cohortId",
                "reason",
                "newApplicationId",
              ]);
              checked(() => admissionTransition(p.state, "deferred"));
              v.uuid(input.newApplicationId);
              const next = checked(() =>
                applicationDraft({
                  ...Object.fromEntries(
                    [
                      "firstName",
                      "lastName",
                      "birthDate",
                      "email",
                      "phone",
                    ].map((k) => [k, p[k]]),
                  ),
                  intakeId: input.intakeId,
                  cohortId: input.cohortId,
                }),
              );
              const targetIntake = eligible(structure, next, false);
              if (next.intakeId === p.intakeId)
                fail(400, "ADMISSION_DIFFERENT_INTAKE_REQUIRED");
              const policy = (
                await c.query(
                  "SELECT version,payload FROM admission_policies WHERE school_id=$1 AND intake_id=$2",
                  [s, next.intakeId],
                )
              ).rows[0];
              if (!policy) fail(409, "ADMISSION_CHECKLIST_NOT_CONFIGURED");
              const deferred = {
                ...next,
                academicSnapshot: Object.fromEntries(
                  [
                    "programId",
                    "curriculumId",
                    "campusId",
                    "entryPeriodId",
                  ].map((k) => [k, targetIntake[k]]),
                ),
                state: "draft",
                reference: "APP-" + input.newApplicationId,
                policyVersion: policy.version,
                documents: policy.payload.documents.map((d) => ({
                  ...d,
                  verified: false,
                  evidence: null,
                })),
                conditions: [],
                history: [
                  {
                    action: "deferred.from",
                    actor,
                    at: new Date().toISOString(),
                    applicationId: id,
                    reason: checked(() => admissionReason(input.reason)),
                  },
                ],
                conversion: null,
                previousApplicationId: id,
              };
              await c.query(
                "INSERT INTO admission_applications(school_id,id,payload) VALUES($1,$2,$3)",
                [s, input.newApplicationId, deferred],
              );
              p.state = "deferred";
              p.nextApplicationId = input.newApplicationId;
            } else if (action === "admit") {
              v.fields(input, [
                "version",
                "duplicateIds",
                "existingStudentId",
                "reason",
              ]);
              if (p.state !== "accepted")
                fail(409, "ADMISSION_ACCEPTANCE_REQUIRED");
              const intake = eligible(structure, p);
              if (
                p.offerExpiresOn < admissionDay() ||
                p.conditions.some((q) => !q.satisfied) ||
                p.documents.some((d) => d.required && !d.verified)
              )
                fail(409, "ADMISSION_REQUIREMENTS_INCOMPLETE");
              await c.query(
                "SELECT sequence FROM sync_heads WHERE school_id=$1 FOR UPDATE",
                [s],
              );
              const candidates = await duplicates(c, s, p, id);
              if (
                !Array.isArray(input.duplicateIds) ||
                input.duplicateIds.length !== candidates.length ||
                new Set(input.duplicateIds).size !== candidates.length ||
                candidates.some((q) => !input.duplicateIds.includes(q.id))
              )
                fail(409, "ADMISSION_DUPLICATE_REVIEW_CHANGED");
              let studentId = input.existingStudentId,
                admissionNumber;
              if (studentId) {
                v.uuid(studentId);
                if (
                  !candidates.some(
                    (q) => q.type === "student" && q.id === studentId,
                  )
                )
                  fail(400, "ADMISSION_INVALID_STUDENT_LINK");
                const student = (
                  await c.query(
                    "SELECT payload FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted",
                    [s, studentId],
                  )
                ).rows[0];
                if (!student?.payload.active)
                  fail(409, "ADMISSION_STUDENT_INACTIVE");
                admissionNumber = student.payload.admissionNumber;
              } else {
                studentId = randomUUID();
                const yr = admissionDay().slice(0, 4);
                let number;
                do {
                  number = (
                    await c.query(
                      "UPDATE admission_heads SET next_number=next_number+1 WHERE school_id=$1 RETURNING (next_number-1)::text AS number",
                      [s],
                    )
                  ).rows[0].number;
                  admissionNumber = `SCH-${yr}-${number.padStart(6, "0")}`;
                } while (
                  (
                    await c.query(
                      "SELECT 1 FROM sync_records WHERE school_id=$1 AND entity_type='student' AND upper(payload->>'admissionNumber')=$2",
                      [s, admissionNumber],
                    )
                  ).rowCount
                );
                const studentPayload = {
                  admissionNumber,
                  firstName: p.firstName,
                  lastName: p.lastName,
                  birthDate: p.birthDate,
                  active: true,
                };
                const row = (
                  await c.query(
                    "INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) VALUES($1,'student',$2,1,$3) RETURNING updated_at",
                    [s, studentId, studentPayload],
                  )
                ).rows[0];
                const seq = (
                  await c.query(
                    "UPDATE sync_heads SET sequence=sequence+1 WHERE school_id=$1 RETURNING sequence::text",
                    [s],
                  )
                ).rows[0].sequence;
                await c.query(
                  "INSERT INTO sync_changes(school_id,sequence,record) VALUES($1,$2,$3)",
                  [
                    s,
                    seq,
                    {
                      schoolId: s,
                      entityType: "student",
                      entityId: studentId,
                      version: 1,
                      deleted: false,
                      payload: studentPayload,
                      updatedAt: row.updated_at.toISOString(),
                    },
                  ],
                );
              }
              if (
                (
                  await c.query(
                    "SELECT 1 FROM student_program_registrations WHERE school_id=$1 AND student_id=$2 AND intake_id=$3",
                    [s, studentId, p.intakeId],
                  )
                ).rowCount
              )
                fail(409, "ADMISSION_ALREADY_REGISTERED");
              if (
                (
                  await c.query(
                    "SELECT 1 FROM student_program_registrations WHERE school_id=$1 AND student_id=$2",
                    [s, studentId],
                  )
                ).rowCount
              )
                fail(409, "ADMISSION_EXISTING_PROGRAM_REQUIRES_REVIEW");
              if (p.cohortId) {
                const capacity = structure.find((r) => r.id === p.cohortId)
                  ?.payload.capacity;
                if (capacity !== null && capacity !== undefined) {
                  const count = Number(
                    (
                      await c.query(
                        "SELECT count(*) FROM student_program_registrations WHERE school_id=$1 AND cohort_id=$2 AND status IN ('pending_registration','active')",
                        [s, p.cohortId],
                      )
                    ).rows[0].count,
                  );
                  if (count >= capacity) fail(409, "ADMISSION_COHORT_FULL");
                }
              }
              const registrationId = randomUUID();
              await c.query(
                "INSERT INTO student_program_registrations(school_id,id,application_id,student_id,intake_id,program_id,curriculum_id,cohort_id,admission_number) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
                [
                  s,
                  registrationId,
                  id,
                  studentId,
                  p.intakeId,
                  intake.programId,
                  intake.curriculumId,
                  p.cohortId,
                  admissionNumber,
                ],
              );
              p.state = "admitted";
              p.conversion = {
                studentId,
                admissionNumber,
                registrationId,
                programId: intake.programId,
                curriculumId: intake.curriculumId,
                intakeId: p.intakeId,
                cohortId: p.cohortId,
                status: "pending_registration",
              };
            } else fail(400, "ADMISSION_INVALID_COMMAND");
          }
          const reason =
            input.reason === undefined
              ? null
              : checked(() => admissionReason(input.reason));
          p.history.push({
            action,
            state: p.state,
            actor,
            at: new Date().toISOString(),
            reason,
            ...(action === "document"
              ? {
                  document: {
                    code: input.code,
                    before: old.payload.documents.find(
                      (d) => d.code === input.code,
                    ),
                    after: p.documents.find((d) => d.code === input.code),
                  },
                }
              : {}),
            ...(action === "conditions"
              ? {
                  conditions: {
                    before: old.payload.conditions,
                    after: p.conditions,
                  },
                }
              : {}),
            ...(action === "edit"
              ? {
                  identity: {
                    before: Object.fromEntries(
                      [
                        "firstName",
                        "lastName",
                        "birthDate",
                        "email",
                        "phone",
                        "cohortId",
                      ].map((k) => [k, old.payload[k]]),
                    ),
                    after: Object.fromEntries(
                      [
                        "firstName",
                        "lastName",
                        "birthDate",
                        "email",
                        "phone",
                        "cohortId",
                      ].map((k) => [k, p[k]]),
                    ),
                  },
                }
              : {}),
            ...(action === "transition" && p.state === "offered"
              ? { offerExpiresOn: p.offerExpiresOn }
              : {}),
          });
          if (p.history.length > 250) fail(409, "ADMISSION_HISTORY_LIMIT");
          if (Buffer.byteLength(JSON.stringify(p)) > 32768)
            fail(413, "ADMISSION_RECORD_TOO_LARGE");
          if (old)
            await c.query(
              "UPDATE admission_applications SET payload=$3,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
              [s, id, p],
            );
          else
            await c.query(
              "INSERT INTO admission_applications(school_id,id,payload) VALUES($1,$2,$3)",
              [s, id, p],
            );
          record = { id, version: (old?.version ?? 0) + 1, payload: p };
        }
        await c.query(
          "UPDATE admission_heads SET revision=revision+1 WHERE school_id=$1",
          [s],
        );
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
          [
            s,
            actor,
            "admissions." + action,
            id,
            { version: record.version, state: record.payload.state ?? null },
          ],
        );
        const response = { record };
        await c.query(
          "INSERT INTO admission_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, request.operationId, actor, hash, response],
        );
        return response;
      });
    },
  };
}

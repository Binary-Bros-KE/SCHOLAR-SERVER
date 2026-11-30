import { progressionClosureEvidence } from "./progression.js";
import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { hashToken } from "./security.js";
import { WEB_CONTEXT, authorizeWebAdmin } from "./web-context.js";
import { assertOfferingSchedule } from "./teaching-schedule.js";
import {
  ACADEMIC_KINDS,
  normalizeAcademic,
  validateAcademicChange,
  academicKey,
  canonicalAcademic,
} from "./domain/academics.js";

export function createAcademicService(pool, { withSchool }) {
  function within(token, schoolId, context, work) {
    return withSchool(
      token,
      schoolId,
      false,
      async (c, actor, membership) => {
        if (context?.[WEB_CONTEXT]) {
          await authorizeWebAdmin(
            c,
            token,
            schoolId,
            actor.user_id,
            membership,
            context,
          );
          return work(c, actor.user_id);
        }
        if (!(membership.role === "owner" && membership.legacy_access)) {
          if (context?.workspace !== "admin")
            fail(403, "ADMIN_CONTEXT_REQUIRED");
          v.uuid(context.deviceId);
          v.token(context.deviceToken);
          if (
            !(
              await c.query(
                "SELECT 1 FROM workspace_assignments a JOIN devices d ON d.school_id=a.school_id AND d.user_id=a.user_id WHERE a.school_id=$1 AND a.user_id=$2 AND a.workspace='admin' AND a.role='super_admin' AND d.workspace='admin' AND d.id=$3 AND d.token_hash=$4 AND d.revoked_at IS NULL",
                [
                  schoolId,
                  actor.user_id,
                  context.deviceId,
                  hashToken(context.deviceToken),
                ],
              )
            ).rowCount
          )
            fail(403, "FORBIDDEN");
        }
        return work(c, actor.user_id);
      },
      true,
    );
  }
  async function head(c, schoolId, write = false) {
    await c.query(
      "INSERT INTO academic_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
      [schoolId],
    );
    return (
      await c.query(
        "SELECT revision::text FROM academic_heads WHERE school_id=$1 " +
          (write ? "FOR UPDATE" : "FOR SHARE"),
        [schoolId],
      )
    ).rows[0].revision;
  }
  async function contextFor(c, schoolId) {
    const legacy = (
      await c.query(
        "SELECT entity_type AS \"entityType\",entity_id AS \"entityId\",version,payload,deleted FROM sync_records WHERE school_id=$1 AND entity_type IN ('academicYear','term','class') AND NOT deleted ORDER BY entity_type,entity_id LIMIT 2001",
        [schoolId],
      )
    ).rows;
    const employeeDepartments = (
      await c.query(
        "SELECT id,name,active FROM employee_departments WHERE school_id=$1 ORDER BY name LIMIT 2001",
        [schoolId],
      )
    ).rows;
    if (legacy.length > 2000 || employeeDepartments.length > 2000)
      fail(413, "ACADEMIC_CONTEXT_LIMIT");
    return { legacy, employeeDepartments };
  }
  function checked(work) {
    try {
      return work();
    } catch (error) {
      if (error.code?.startsWith("ACADEMIC_")) fail(400, error.code);
      throw error;
    }
  }
  async function store(c, schoolId, id, kind, p, old, records, context) {
    if (
      kind === "period" &&
      old &&
      old.payload.status !== "closed" &&
      p.status === "closed"
    ) {
      if (
        JSON.stringify(canonicalAcademic(p)) !==
        JSON.stringify(canonicalAcademic({ ...old.payload, status: "closed" }))
      )
        fail(409, "STALE_PROGRESSION_REVIEW");
      const review = await progressionClosureEvidence(c, schoolId, id);
      if (!review.ready) fail(409, "SEMESTER_CLOSE_BLOCKED");
    }
    if (
      old &&
      kind === "offering" &&
      (await c.query("SELECT to_regclass('teaching_plans') AS name")).rows[0]
        .name &&
      ["unitId", "periodId", "campusId", "curriculumIds"].some(
        (k) => JSON.stringify(p[k]) !== JSON.stringify(old.payload[k]),
      ) &&
      (
        await c.query(
          "SELECT 1 FROM teaching_plans WHERE school_id=$1 AND offering_id=$2 UNION ALL SELECT 1 FROM teaching_meetings WHERE school_id=$1 AND offering_id=$2 LIMIT 1",
          [schoolId, id],
        )
      ).rowCount
    )
      fail(409, "TEACHING_HISTORY_PROTECTED");
    // Academic edits must preserve the meaning of historical registration references.
    if (
      old &&
      (
        await c.query(
          "SELECT to_regclass('student_program_registrations') AS table_name",
        )
      ).rows[0].table_name
    ) {
      if (
        kind === "intake" &&
        ["programId", "curriculumId", "entryPeriodId", "campusId"].some(
          (k) => p[k] !== old.payload[k],
        ) &&
        (
          await c.query(
            "SELECT 1 FROM student_program_registrations WHERE school_id=$1 AND intake_id=$2 LIMIT 1",
            [schoolId, id],
          )
        ).rowCount
      )
        fail(409, "REGISTRATION_HISTORY_PROTECTED");
      if (kind === "cohort") {
        if (
          p.intakeId !== old.payload.intakeId &&
          (
            await c.query(
              "SELECT 1 FROM student_program_registrations WHERE school_id=$1 AND cohort_id=$2 LIMIT 1",
              [schoolId, id],
            )
          ).rowCount
        )
          fail(409, "REGISTRATION_HISTORY_PROTECTED");
        const count = Number(
          (
            await c.query(
              "SELECT count(*) FROM student_program_registrations WHERE school_id=$1 AND cohort_id=$2 AND status IN ('pending_registration','active')",
              [schoolId, id],
            )
          ).rows[0].count,
        );
        if (p.capacity !== null && p.capacity < count)
          fail(409, "REGISTRATION_CAPACITY_BELOW_ENROLLMENT");
      }
    }
    if (
      old &&
      kind === "offering" &&
      (
        await c.query(
          "SELECT to_regclass('course_registrations') AS table_name",
        )
      ).rows[0].table_name
    ) {
      const counts = (
        await c.query(
          "SELECT count(*) AS total,count(*) FILTER(WHERE status='registered') AS active FROM course_registrations WHERE school_id=$1 AND offering_id=$2",
          [schoolId, id],
        )
      ).rows[0];
      if (
        Number(counts.total) &&
        ["unitId", "periodId", "campusId", "curriculumIds"].some(
          (k) => JSON.stringify(p[k]) !== JSON.stringify(old.payload[k]),
        )
      )
        fail(409, "REGISTRATION_HISTORY_PROTECTED");
      if (
        (p.capacity !== null && p.capacity < Number(counts.active)) ||
        (p.status === "cancelled" && Number(counts.active))
      )
        fail(409, "REGISTRATION_CAPACITY_BELOW_ENROLLMENT");
    }
    if (Buffer.byteLength(JSON.stringify(p)) > 262144)
      fail(413, "ACADEMIC_RECORD_TOO_LARGE");
    checked(() =>
      validateAcademicChange(
        kind,
        id,
        p,
        old?.payload ?? null,
        records,
        context,
      ),
    );
    if (old)
      await c.query(
        "UPDATE academic_entities SET payload=$3,business_key=$4,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
        [schoolId, id, p, academicKey(kind, p)],
      );
    else
      await c.query(
        "INSERT INTO academic_entities(school_id,id,kind,business_key,payload) VALUES($1,$2,$3,$4,$5)",
        [schoolId, id, kind, academicKey(kind, p), p],
      );
    if (["period", "offering"].includes(kind))
      await assertOfferingSchedule(
        c,
        schoolId,
        kind === "offering" ? id : null,
      );
    return { id, kind, payload: p, version: (old?.version ?? 0) + 1 };
  }
  return {
    async academicCatalog(token, schoolId, context, query = {}) {
      return within(token, schoolId, context, async (c) => {
        const revision = await head(c, schoolId);
        if (query.revision !== undefined && query.revision !== revision)
          fail(409, "ACADEMIC_CATALOG_CHANGED");
        const after = query.after || null;
        if (after) v.uuid(after);
        const candidates = (
          await c.query(
            "SELECT id,kind,payload,version FROM academic_entities WHERE school_id=$1 AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 101",
            [schoolId, after],
          )
        ).rows;
        const initialContext = !after ? await contextFor(c, schoolId) : {};
        if (Buffer.byteLength(JSON.stringify(initialContext)) > 650000)
          fail(413, "ACADEMIC_CONTEXT_LIMIT");
        const records = [];
        let bytes = 0;
        for (const row of candidates.slice(0, 100)) {
          const size = Buffer.byteLength(JSON.stringify(row));
          if (records.length && bytes + size > 262144) break;
          records.push(row);
          bytes += size;
        }
        return {
          revision,
          records,
          next: candidates.length > records.length ? records.at(-1).id : null,
          ...initialContext,
        };
      });
    },
    async academicCommand(token, schoolId, context, request) {
      v.fields(request, ["operationId", "action", "subjectId", "input"]);
      v.uuid(request.operationId);
      v.uuid(request.subjectId);
      if (
        ![
          "create",
          "update",
          "legacy.adoptYear",
          "legacy.adoptTerm",
          "legacy.mapClass",
        ].includes(request.action)
      )
        fail(400, "ACADEMIC_INVALID_COMMAND");
      return within(token, schoolId, context, async (c, actor) => {
        await head(c, schoolId, true);
        const hash = createHash("sha256")
          .update(JSON.stringify(canonicalAcademic(request)))
          .digest("hex");
        const receipt = (
          await c.query(
            "SELECT actor_id,request_hash,response FROM academic_commands WHERE school_id=$1 AND operation_id=$2",
            [schoolId, request.operationId],
          )
        ).rows[0];
        if (receipt) {
          if (receipt.actor_id !== actor || receipt.request_hash !== hash)
            fail(409, "OPERATION_REUSED");
          return receipt.response;
        }
        const records = (
            await c.query(
              "SELECT id,kind,payload,version FROM academic_entities WHERE school_id=$1",
              [schoolId],
            )
          ).rows,
          context = await contextFor(c, schoolId);
        const { action, subjectId: id, input } = request;
        let result;
        if (action === "create" || action === "update") {
          v.fields(
            input,
            action === "create"
              ? ["kind", "payload"]
              : ["kind", "payload", "version"],
          );
          if (
            !ACADEMIC_KINDS.includes(input.kind) ||
            input.kind === "legacyMap"
          )
            fail(400, "ACADEMIC_INVALID_KIND");
          const old = records.find((r) => r.id === id);
          if (action === "create" && old) fail(409, "ACADEMIC_RECORD_EXISTS");
          if (action === "update" && (!old || old.kind !== input.kind))
            fail(404, "NOT_FOUND");
          if (old && old.version !== input.version)
            fail(409, "STALE_ACADEMIC_RECORD");
          const payload = checked(() =>
            normalizeAcademic(input.kind, input.payload),
          );
          result = await store(
            c,
            schoolId,
            id,
            input.kind,
            payload,
            old,
            records,
            context,
          );
        } else {
          v.fields(
            input,
            action === "legacy.adoptYear"
              ? ["sourceId"]
              : action === "legacy.adoptTerm"
                ? ["sourceId", "ordinal", "kind"]
                : ["sourceId", "cohortId"],
          );
          v.uuid(input.sourceId);
          const sourceType =
            action === "legacy.adoptYear"
              ? "academicYear"
              : action === "legacy.adoptTerm"
                ? "term"
                : "class";
          const source = context.legacy.find(
            (r) => r.entityType === sourceType && r.entityId === input.sourceId,
          );
          if (!source) fail(404, "ACADEMIC_LEGACY_SOURCE_NOT_FOUND");
          if (
            records.some(
              (r) =>
                r.kind === "legacyMap" &&
                r.payload.sourceId === input.sourceId &&
                r.payload.sourceType === sourceType,
            )
          )
            fail(409, "ACADEMIC_LEGACY_ALREADY_MAPPED");
          let targetType, targetId;
          if (action === "legacy.adoptYear") {
            targetType = "year";
            targetId = source.entityId;
            if (records.some((r) => r.id === targetId))
              fail(409, "ACADEMIC_RECORD_EXISTS");
            result = await store(
              c,
              schoolId,
              targetId,
              "year",
              checked(() =>
                normalizeAcademic("year", {
                  name: source.payload.name,
                  startDate: source.payload.startDate,
                  endDate: source.payload.endDate,
                  status: source.payload.status,
                }),
              ),
              null,
              records,
              context,
            );
            records.push(result);
          } else if (action === "legacy.adoptTerm") {
            targetType = "period";
            targetId = source.entityId;
            if (records.some((r) => r.id === targetId))
              fail(409, "ACADEMIC_RECORD_EXISTS");
            result = await store(
              c,
              schoolId,
              targetId,
              "period",
              checked(() =>
                normalizeAcademic("period", {
                  yearId: source.payload.academicYearId,
                  name: source.payload.name,
                  kind: input.kind,
                  ordinal: input.ordinal,
                  startDate: source.payload.startDate,
                  endDate: source.payload.endDate,
                  registrationStart: null,
                  registrationEnd: null,
                  teachingStart: null,
                  teachingEnd: null,
                  examStart: null,
                  examEnd: null,
                  status: "planned",
                }),
              ),
              null,
              records,
              context,
            );
            records.push(result);
          } else {
            targetType = "cohort";
            targetId = v.uuid(input.cohortId);
            result = records.find(
              (r) => r.kind === "cohort" && r.id === targetId,
            );
            if (!result) fail(404, "NOT_FOUND");
          }
          const mapping = checked(() =>
            normalizeAcademic("legacyMap", {
              sourceType,
              sourceId: source.entityId,
              sourceVersion: source.version,
              targetType,
              targetId,
            }),
          );
          await store(
            c,
            schoolId,
            id,
            "legacyMap",
            mapping,
            null,
            records,
            context,
          );
        }
        const revision = (
          await c.query(
            "UPDATE academic_heads SET revision=revision+1 WHERE school_id=$1 RETURNING revision::text",
            [schoolId],
          )
        ).rows[0].revision;
        const response = { record: result, revision };
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
          [
            schoolId,
            actor,
            "academics." + action,
            id,
            { kind: result.kind, version: result.version },
          ],
        );
        await c.query(
          "INSERT INTO academic_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [schoolId, request.operationId, actor, hash, response],
        );
        return response;
      });
    },
  };
}

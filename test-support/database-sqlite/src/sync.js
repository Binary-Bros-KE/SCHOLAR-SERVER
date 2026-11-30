import { randomUUID } from "node:crypto";
import {
  isUuid,
  validateRecord,
  validateServerOrigin,
} from "../../contracts/index.js";
import {
  DOMAIN_TYPES,
  normalizePayload,
  validateDomainChange,
  references,
  DomainError,
  attendanceId,
} from "../../../src/domain/index.js";

export function createSyncStorage(db, transaction, getIdentity, getSchool) {
  const pendingSQL = "acknowledged_at IS NULL AND discarded_at IS NULL";
  function requireSchool() {
    const id = getIdentity().schoolId;
    if (!id) throw new Error("School setup is required");
    return id;
  }
  function shadow(record) {
    const old = remote(record.entityType, record.entityId);
    if (!old || record.version >= old.version)
      db.prepare(
        `INSERT INTO server_records VALUES (?, ?, ?)
      ON CONFLICT(entity_type, entity_id) DO UPDATE SET record = excluded.record`,
      ).run(record.entityType, record.entityId, JSON.stringify(record));
  }
  function remote(type, id) {
    const row = db
      .prepare(
        "SELECT record FROM server_records WHERE entity_type = ? AND entity_id = ?",
      )
      .get(type, id);
    return row ? JSON.parse(String(row.record)) : null;
  }
  function hasPending(type, id) {
    return !!db
      .prepare(
        `SELECT 1 FROM outbox WHERE entity_type = ? AND entity_id = ? AND ${pendingSQL} LIMIT 1`,
      )
      .get(type, id);
  }
  function local(type, id) {
    if (type === "school") {
      const school = getSchool();
      if (!school || school.id !== id) throw new Error("School mismatch");
      return {
        entityType: type,
        entityId: id,
        schoolId: school.id,
        version: school.serverVersion,
        localRevision: school.localRevision,
        deleted: false,
        payload: { name: school.name },
        updatedAt: school.updatedAt,
      };
    }
    if (DOMAIN_TYPES.includes(type)) {
      const row = db
        .prepare(
          "SELECT * FROM domain_records WHERE entity_type = ? AND entity_id = ? AND school_id = ?",
        )
        .get(type, id, requireSchool());
      return row
        ? {
            entityType: type,
            entityId: id,
            schoolId: String(row.school_id),
            version: Number(row.server_version),
            localRevision: Number(row.local_revision),
            deleted: !!row.deleted,
            payload:
              row.payload === null ? null : JSON.parse(String(row.payload)),
            updatedAt: String(row.updated_at),
          }
        : null;
    }
    const row = db
      .prepare("SELECT * FROM local_notes WHERE id = ? AND school_id = ?")
      .get(id, requireSchool());
    return row
      ? {
          entityType: type,
          entityId: id,
          schoolId: String(row.school_id),
          version: Number(row.server_version),
          localRevision: Number(row.local_revision),
          deleted: !!row.deleted,
          payload:
            row.payload === null ? null : JSON.parse(String(row.payload)),
          updatedAt: String(row.updated_at),
        }
      : null;
  }
  function writeRemote(record) {
    if (record.entityType === "school") {
      db.prepare(
        "UPDATE schools SET name = ?, server_version = ?, updated_at = ? WHERE id = ?",
      ).run(
        record.payload.name,
        record.version,
        record.updatedAt,
        record.entityId,
      );
    } else if (DOMAIN_TYPES.includes(record.entityType)) {
      db.prepare(
        `INSERT INTO domain_records(entity_type, entity_id, school_id, payload, deleted, server_version, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(entity_type, entity_id) DO UPDATE SET payload = excluded.payload,
        deleted = excluded.deleted, server_version = excluded.server_version, updated_at = excluded.updated_at`,
      ).run(
        record.entityType,
        record.entityId,
        record.schoolId,
        record.payload === null ? null : JSON.stringify(record.payload),
        Number(record.deleted),
        record.version,
        record.updatedAt ?? new Date().toISOString(),
      );
    } else {
      db.prepare(
        `INSERT INTO local_notes(id, school_id, payload, deleted, server_version, updated_at) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, deleted = excluded.deleted,
        server_version = excluded.server_version, updated_at = excluded.updated_at`,
      ).run(
        record.entityId,
        record.schoolId,
        record.payload === null ? null : JSON.stringify(record.payload),
        Number(record.deleted),
        record.version,
        record.updatedAt ?? new Date().toISOString(),
      );
    }
  }
  function queue(record) {
    db.prepare(
      `INSERT INTO outbox(operation_id, school_id, device_id, entity_type, entity_id, operation,
      base_version, local_revision, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      requireSchool(),
      getIdentity().deviceId,
      record.entityType,
      record.entityId,
      record.deleted ? "delete" : "upsert",
      record.version,
      record.localRevision,
      record.payload === null ? null : JSON.stringify(record.payload),
      record.updatedAt,
    );
  }
  function assertCompatible(schoolId, serverOrigin) {
    if (!isUuid(schoolId)) throw new Error("Invalid school ID");
    serverOrigin = validateServerOrigin(serverOrigin);
    const identity = getIdentity();
    const binding = db
      .prepare("SELECT * FROM cloud_binding WHERE singleton = 1")
      .get();
    if (
      (identity.schoolId && identity.schoolId !== schoolId) ||
      (binding &&
        (binding.school_id !== schoolId ||
          binding.server_origin !== serverOrigin))
    ) {
      throw new Error(
        "ENROLLMENT_MISMATCH: preserve this installation and its pending work; use a separate profile",
      );
    }
  }
  function domainRecords(type = undefined) {
    if (type !== undefined && !DOMAIN_TYPES.includes(type))
      throw new Error("UNKNOWN_ENTITY_TYPE");
    return db
      .prepare(
        `SELECT entity_type, entity_id FROM domain_records WHERE school_id = ? AND deleted = 0
      AND (? IS NULL OR entity_type = ?) ORDER BY entity_type, entity_id`,
      )
      .all(requireSchool(), type ?? null, type ?? null)
      .map((row) => {
        const record = local(String(row.entity_type), String(row.entity_id));
        if (!record) throw new Error("School record disappeared");
        return record;
      });
  }
  function dependenciesBlocked(row) {
    if (!DOMAIN_TYPES.includes(row.entity_type) || row.payload === null)
      return false;
    return references(
      String(row.entity_type),
      JSON.parse(String(row.payload)),
    ).some((ref) => {
      if (
        db
          .prepare(
            `SELECT 1 FROM sync_conflicts c JOIN outbox blocked ON blocked.operation_id = c.operation_id
        WHERE blocked.entity_type = ? AND blocked.entity_id = ?`,
          )
          .get(ref.entityType, ref.entityId)
      )
        return true;
      return (
        hasPending(ref.entityType, ref.entityId) &&
        !(remote(ref.entityType, ref.entityId)?.version > 0)
      );
    });
  }

  return {
    saveSchoolRecord(type, input, id = undefined) {
      if (!DOMAIN_TYPES.includes(type))
        throw new Error("UNKNOWN_ENTITY_TYPE_OR_ID");
      const payload = normalizePayload(type, input);
      if (id === undefined)
        id =
          type === "attendance"
            ? attendanceId(payload.studentId, payload.date)
            : type === "attendanceSettings"
              ? requireSchool()
              : randomUUID();
      if (!isUuid(id)) throw new Error("UNKNOWN_ENTITY_TYPE_OR_ID");
      if (
        type === "attendance" &&
        id !== attendanceId(payload.studentId, payload.date)
      )
        throw new Error("INVALID_ATTENDANCE_ID");
      if (type === "attendanceSettings" && id !== requireSchool())
        throw new Error("INVALID_ATTENDANCE_SETTINGS_ID");
      return transaction(() => {
        const previous = local(type, id);
        validateDomainChange(
          type,
          id,
          payload,
          domainRecords(),
          previous?.deleted ? null : previous?.payload,
        );
        if (
          previous &&
          !previous.deleted &&
          JSON.stringify(normalizePayload(type, previous.payload)) ===
            JSON.stringify(payload)
        )
          return previous;
        const record = {
          schoolId: requireSchool(),
          entityType: type,
          entityId: id,
          version: previous?.version ?? 0,
          localRevision: (previous?.localRevision ?? 0) + 1,
          deleted: false,
          payload,
          updatedAt: new Date().toISOString(),
        };
        writeRemote(record);
        db.prepare(
          "UPDATE domain_records SET local_revision = ? WHERE entity_type = ? AND entity_id = ?",
        ).run(record.localRevision, type, id);
        queue(record);
        return record;
      });
    },
    listSchoolRecords: domainRecords,
    getStudentProfile(studentId) {
      if (!isUuid(studentId)) throw new Error("Invalid student ID");
      const student = local("student", studentId);
      if (!student || student.deleted) return null;
      const all = domainRecords();
      return {
        student,
        guardians: all
          .filter(
            (r) =>
              r.entityType === "studentGuardian" &&
              r.payload.studentId === studentId,
          )
          .map((link) => ({
            link,
            guardian: local("guardian", link.payload.guardianId),
          })),
        enrollments: all
          .filter(
            (r) =>
              r.entityType === "enrollment" &&
              r.payload.studentId === studentId,
          )
          .map((enrollment) => ({
            enrollment,
            classroom: local("class", enrollment.payload.classId),
            academicYear: local(
              "academicYear",
              enrollment.payload.academicYearId,
            ),
          })),
      };
    },
    assertCompatible,
    enrollSchool({ schoolId, name, serverOrigin }) {
      assertCompatible(schoolId, serverOrigin);
      if (typeof name !== "string" || !name.trim() || name.trim().length > 200)
        throw new Error("Invalid school name");
      return transaction(() => {
        if (!getIdentity().schoolId) {
          const now = new Date().toISOString();
          db.prepare(
            "INSERT INTO schools(id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
          ).run(schoolId, name.trim(), now, now);
          db.prepare(
            "UPDATE installation SET school_id = ? WHERE singleton = 1",
          ).run(schoolId);
          db.prepare("INSERT INTO sync_state(school_id) VALUES (?)").run(
            schoolId,
          );
        }
        db.prepare("INSERT OR IGNORE INTO cloud_binding VALUES (1, ?, ?)").run(
          schoolId,
          validateServerOrigin(serverOrigin),
        );
        return getSchool();
      });
    },
    getBinding() {
      const row = db
        .prepare("SELECT * FROM cloud_binding WHERE singleton = 1")
        .get();
      return row
        ? {
            schoolId: String(row.school_id),
            serverOrigin: String(row.server_origin),
          }
        : null;
    },
    saveNote(text, id = randomUUID()) {
      if (
        !isUuid(id) ||
        typeof text !== "string" ||
        !text.trim() ||
        text.trim().length > 2000
      )
        throw new Error("Invalid foundation note");
      return transaction(() => {
        const previous = local("note", id);
        if (
          previous &&
          !previous.deleted &&
          previous.payload.text === text.trim()
        )
          return previous;
        const record = {
          entityType: "note",
          entityId: id,
          schoolId: requireSchool(),
          version: previous?.version ?? 0,
          localRevision: (previous?.localRevision ?? 0) + 1,
          payload: { text: text.trim() },
          deleted: false,
          updatedAt: new Date().toISOString(),
        };
        writeRemote(record);
        db.prepare(
          "UPDATE local_notes SET local_revision = ? WHERE id = ?",
        ).run(record.localRevision, id);
        queue(record);
        return record;
      });
    },
    deleteNote(id) {
      if (!isUuid(id)) throw new Error("Invalid note ID");
      return transaction(() => {
        const previous = local("note", id);
        if (!previous) throw new Error("Note not found");
        if (previous.deleted) return;
        const record = {
          ...previous,
          payload: null,
          deleted: true,
          localRevision: previous.localRevision + 1,
          updatedAt: new Date().toISOString(),
        };
        writeRemote(record);
        db.prepare(
          "UPDATE local_notes SET local_revision = ? WHERE id = ?",
        ).run(record.localRevision, id);
        queue(record);
      });
    },
    listNotes() {
      return db
        .prepare(
          "SELECT id FROM local_notes WHERE school_id = ? AND deleted = 0 ORDER BY id",
        )
        .all(requireSchool())
        .map((row) => {
          const record = local("note", String(row.id));
          if (!record) throw new Error("Note disappeared");
          return record;
        });
    },
    prepareNextChange() {
      return transaction(() => {
        const candidates = db
          .prepare(
            `SELECT o.* FROM outbox o WHERE o.acknowledged_at IS NULL AND o.discarded_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM outbox earlier WHERE earlier.entity_type = o.entity_type AND earlier.entity_id = o.entity_id
            AND earlier.sequence < o.sequence AND earlier.acknowledged_at IS NULL AND earlier.discarded_at IS NULL)
          AND NOT EXISTS (SELECT 1 FROM sync_conflicts c JOIN outbox blocked ON blocked.operation_id = c.operation_id
            WHERE blocked.entity_type = o.entity_type AND blocked.entity_id = o.entity_id)
          ORDER BY o.sequence`,
          )
          .all();
        const row = candidates.find(
          (candidate) => !dependenciesBlocked(candidate),
        );
        if (!row) return null;
        if (row.wire_payload) return JSON.parse(String(row.wire_payload));
        const wire = {
          operationId: String(row.operation_id),
          schoolId: String(row.school_id),
          deviceId: String(row.device_id),
          entityType: String(row.entity_type),
          entityId: String(row.entity_id),
          operation: String(row.operation),
          baseVersion: Number(row.base_version),
          localRevision: Number(row.local_revision),
          payload:
            row.payload === null ? null : JSON.parse(String(row.payload)),
        };
        db.prepare(
          "UPDATE outbox SET wire_payload = ? WHERE operation_id = ?",
        ).run(JSON.stringify(wire), wire.operationId);
        return wire;
      });
    },
    applyPushResponse(response) {
      const schoolId = requireSchool();
      if (
        response?.protocolVersion !== 1 ||
        !["accepted", "conflict", "rejected"].includes(response.outcome)
      )
        throw new Error("INVALID_SYNC_RESPONSE");
      const record = validateRecord(response.record, schoolId);
      return transaction(() => {
        const row = db
          .prepare("SELECT * FROM outbox WHERE operation_id = ?")
          .get(response.operationId);
        if (
          !row?.wire_payload ||
          row.school_id !== schoolId ||
          row.entity_type !== record.entityType ||
          row.entity_id !== record.entityId
        )
          throw new Error("UNEXPECTED_ACKNOWLEDGEMENT");
        if (row.acknowledged_at || row.discarded_at) return;
        const wire = JSON.parse(String(row.wire_payload));
        if (
          response.outcome === "accepted" &&
          record.version !== wire.baseVersion + 1
        )
          throw new Error("INVALID_ACK_VERSION");
        shadow(record);
        if (response.outcome !== "accepted") {
          if (
            response.outcome === "rejected" &&
            (typeof response.reason !== "string" ||
              !/^[A-Z_]{1,80}$/.test(response.reason))
          )
            throw new Error("INVALID_REJECTION_REASON");
          db.prepare(
            "INSERT OR IGNORE INTO sync_conflicts(operation_id, created_at, reason) VALUES (?, ?, ?)",
          ).run(
            response.operationId,
            new Date().toISOString(),
            response.reason ?? "VERSION_CONFLICT",
          );
          return;
        }
        db.prepare(
          "UPDATE outbox SET acknowledged_at = ? WHERE operation_id = ?",
        ).run(new Date().toISOString(), response.operationId);
        // Only an acknowledgement of our own operation can rebase subsequent unsent revisions.
        db.prepare(
          `UPDATE outbox SET base_version = ? WHERE entity_type = ? AND entity_id = ? AND sequence > ?
          AND ${pendingSQL} AND wire_payload IS NULL`,
        ).run(record.version, record.entityType, record.entityId, row.sequence);
        if (!hasPending(record.entityType, record.entityId))
          writeRemote(remote(record.entityType, record.entityId));
        else if (record.entityType === "school")
          db.prepare("UPDATE schools SET server_version = ? WHERE id = ?").run(
            record.version,
            record.entityId,
          );
        else if (record.entityType === "note")
          db.prepare(
            "UPDATE local_notes SET server_version = ? WHERE id = ?",
          ).run(record.version, record.entityId);
        else
          db.prepare(
            "UPDATE domain_records SET server_version = ? WHERE entity_type = ? AND entity_id = ?",
          ).run(record.version, record.entityType, record.entityId);
      });
    },
    getSyncState() {
      const row = db
        .prepare("SELECT * FROM sync_state WHERE school_id = ?")
        .get(requireSchool());
      return {
        cursor: row.pull_cursor === null ? "0" : String(row.pull_cursor),
        lastSuccessAt:
          row.last_success_at === null ? null : String(row.last_success_at),
        pending: Number(
          db
            .prepare(`SELECT count(*) AS n FROM outbox WHERE ${pendingSQL}`)
            .get().n,
        ),
        conflicts: Number(
          db.prepare("SELECT count(*) AS n FROM sync_conflicts").get().n,
        ),
      };
    },
    applyPullPage(page) {
      const schoolId = requireSchool();
      if (
        page?.protocolVersion !== 1 ||
        !Array.isArray(page.changes) ||
        page.changes.length > 100 ||
        typeof page.hasMore !== "boolean" ||
        typeof page.nextCursor !== "string" ||
        !/^\d{1,18}$/.test(page.nextCursor)
      )
        throw new Error("INVALID_PULL_PAGE");
      return transaction(() => {
        let cursor = String(
          db
            .prepare(
              "SELECT COALESCE(pull_cursor, ?) AS cursor FROM sync_state WHERE school_id = ?",
            )
            .get("0", schoolId).cursor,
        );
        for (const change of page.changes) {
          if (
            typeof change.sequence !== "string" ||
            !/^\d{1,18}$/.test(change.sequence) ||
            BigInt(change.sequence) !== BigInt(cursor) + 1n
          )
            throw new Error("INVALID_PULL_ORDER");
          const record = validateRecord(change.record, schoolId);
          if (record.version === 0) throw new Error("INVALID_PULL_VERSION");
          shadow(record);
          if (!hasPending(record.entityType, record.entityId))
            writeRemote(remote(record.entityType, record.entityId));
          cursor = change.sequence;
        }
        if (
          cursor !== page.nextCursor ||
          (!page.changes.length && page.hasMore)
        )
          throw new Error("INVALID_PULL_CURSOR");
        db.prepare(
          "UPDATE sync_state SET pull_cursor = ? WHERE school_id = ?",
        ).run(cursor, schoolId);
      });
    },
    listConflicts() {
      return db
        .prepare(
          `SELECT o.*, c.reason FROM sync_conflicts c JOIN outbox o ON o.operation_id = c.operation_id ORDER BY o.sequence`,
        )
        .all()
        .map((row) => ({
          operationId: String(row.operation_id),
          entityType: String(row.entity_type),
          entityId: String(row.entity_id),
          local: local(String(row.entity_type), String(row.entity_id)),
          remote: remote(String(row.entity_type), String(row.entity_id)),
          reason: String(row.reason),
        }));
    },
    resolveConflict(operationId, choice) {
      if (!isUuid(operationId) || !["local", "remote"].includes(choice))
        throw new Error("Invalid conflict resolution");
      return transaction(() => {
        const row = db
          .prepare(
            `SELECT o.* FROM sync_conflicts c JOIN outbox o ON o.operation_id = c.operation_id WHERE o.operation_id = ?`,
          )
          .get(operationId);
        if (!row) throw new Error("Conflict not found");
        const type = String(row.entity_type),
          id = String(row.entity_id);
        const theirs = remote(type, id);
        const ours = local(type, id);
        if (DOMAIN_TYPES.includes(type)) {
          const selected =
            choice === "remote" ? theirs : { ...ours, version: theirs.version };
          const records = domainRecords();
          if (selected.deleted) {
            if (
              records.some((r) =>
                references(r.entityType, r.payload).some(
                  (ref) => ref.entityType === type && ref.entityId === id,
                ),
              )
            )
              throw new DomainError("DEPENDENT_RECORDS_EXIST");
          } else
            validateDomainChange(
              type,
              id,
              selected.payload,
              records,
              theirs.deleted ? null : theirs.payload,
            );
        }
        db.prepare(
          `DELETE FROM sync_conflicts WHERE operation_id IN (SELECT operation_id FROM outbox WHERE entity_type = ? AND entity_id = ?)`,
        ).run(type, id);
        db.prepare(
          `UPDATE outbox SET discarded_at = ?, discard_reason = ? WHERE entity_type = ? AND entity_id = ? AND ${pendingSQL}`,
        ).run(new Date().toISOString(), `resolved-${choice}`, type, id);
        if (choice === "remote") writeRemote(theirs);
        else {
          const record = {
            ...ours,
            version: theirs.version,
            localRevision: ours.localRevision + 1,
            updatedAt: new Date().toISOString(),
          };
          if (type === "school")
            db.prepare(
              "UPDATE schools SET server_version = ?, local_revision = ? WHERE id = ?",
            ).run(record.version, record.localRevision, id);
          else if (type === "note")
            db.prepare(
              "UPDATE local_notes SET server_version = ?, local_revision = ? WHERE id = ?",
            ).run(record.version, record.localRevision, id);
          else
            db.prepare(
              "UPDATE domain_records SET server_version = ?, local_revision = ? WHERE entity_type = ? AND entity_id = ?",
            ).run(record.version, record.localRevision, type, id);
          queue(record);
        }
      });
    },
    markSyncSuccess() {
      db.prepare(
        "UPDATE sync_state SET last_success_at = ? WHERE school_id = ?",
      ).run(new Date().toISOString(), requireSchool());
    },
  };
}

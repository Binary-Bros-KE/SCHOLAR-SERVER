import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { applyMigrations } from './migrations.js';
import { createSyncStorage } from './sync.js';

function schoolName(value) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
    throw new TypeError('School name must contain 1 to 200 characters');
  }
  return value.trim();
}

/** SQLite is owned by the main process; callers receive records, never a SQL handle. */
export function openLocalStore(filename) {
  if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename, { enableForeignKeyConstraints: true, timeout: 5000 });
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
    applyMigrations(db);
    transaction(() => {
      db.prepare(`INSERT OR IGNORE INTO installation(singleton, device_id, created_at) VALUES (1, ?, ?)`)
        .run(randomUUID(), new Date().toISOString());
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function getSchool() {
    const row = db.prepare('SELECT schools.* FROM schools JOIN installation ON installation.school_id = schools.id').get();
    return row ? {
      id: String(row.id), name: String(row.name), serverVersion: Number(row.server_version),
      localRevision: Number(row.local_revision), createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    } : null;
  }

  function getIdentity() {
    const row = db.prepare('SELECT device_id, school_id FROM installation WHERE singleton = 1').get();
    return { deviceId: String(row.device_id), schoolId: row.school_id === null ? null : String(row.school_id) };
  }

  function queueSchool(school) {
    db.prepare(`INSERT INTO outbox (
      operation_id, school_id, device_id, entity_type, entity_id, operation,
      base_version, local_revision, payload, created_at
    ) VALUES (?, ?, ?, 'school', ?, 'upsert', ?, ?, ?, ?)`)
      .run(randomUUID(), school.id, getIdentity().deviceId, school.id, school.serverVersion,
        school.localRevision, JSON.stringify({ name: school.name }), school.updatedAt);
  }

  return {
    ...createSyncStorage(db, transaction, getIdentity, getSchool),
    getIdentity,
    getSchool,
    initializeSchool(name) {
      const normalized = schoolName(name);
      return transaction(() => {
        if (getIdentity().schoolId) throw new Error('This installation already has a school');
        const id = randomUUID();
        const now = new Date().toISOString();
        db.prepare('INSERT INTO schools(id, name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(id, normalized, now, now);
        db.prepare('UPDATE installation SET school_id = ? WHERE singleton = 1').run(id);
        db.prepare('INSERT INTO sync_state(school_id) VALUES (?)').run(id);
        const school = getSchool();
        if (!school) throw new Error('School creation failed');
        queueSchool(school);
        return school;
      });
    },
    renameSchool(name) {
      const normalized = schoolName(name);
      return transaction(() => {
        const existing = getSchool();
        if (!existing) throw new Error('School setup is required');
        if (existing.name === normalized) return existing;
        db.prepare('UPDATE schools SET name = ?, local_revision = local_revision + 1, updated_at = ? WHERE id = ?')
          .run(normalized, new Date().toISOString(), existing.id);
        const school = getSchool();
        if (!school) throw new Error('School update failed');
        queueSchool(school);
        return school;
      });
    },
    /** @returns {import('../../contracts/index.js').PendingChange[]} */
    listPendingChanges(limit = 100) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new RangeError('Batch size must be 1 to 1000');
      return db.prepare('SELECT * FROM outbox WHERE acknowledged_at IS NULL AND discarded_at IS NULL ORDER BY sequence LIMIT ?').all(limit)
        .map((row) => ({
          sequence: Number(row.sequence), operationId: String(row.operation_id), schoolId: String(row.school_id),
          deviceId: String(row.device_id), entityType: row.entity_type, entityId: String(row.entity_id), operation: row.operation,
          baseVersion: Number(row.base_version), localRevision: Number(row.local_revision),
          payload: row.payload === null ? null : JSON.parse(String(row.payload)), createdAt: String(row.created_at),
        }));
    },
    /** @returns {import('../../contracts/index.js').LocalStorageStatus} */
    getStatus() {
      return {
        state: 'ready', schemaVersion: Number(db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version),
        pendingChanges: Number(db.prepare('SELECT COUNT(*) AS count FROM outbox WHERE acknowledged_at IS NULL AND discarded_at IS NULL').get().count),
        schoolConfigured: getIdentity().schoolId !== null,
      };
    },
    close() { db.close(); },
    backupTo: (filename) => backup(db, filename),
  };
}

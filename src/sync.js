import { createHash } from 'node:crypto';
import { fail } from './errors.js';
import * as validate from './validation.js';
import { ALL_ENTITY_TYPES, DOMAIN_TYPES, normalizePayload, validateDomainChange, canWrite, DomainError, attendanceId } from './domain/index.js';
import { loadDomainContext } from './domain-context.js';

function canonical(row, schoolId, entityType, entityId) {
  return row ? { schoolId, entityType, entityId, version: row.version, deleted: row.deleted,
    payload: row.payload, updatedAt: row.updated_at.toISOString() }
    : { schoolId, entityType, entityId, version: 0, deleted: true, payload: null, updatedAt: null };
}

export async function seedSchoolSync(client, schoolId, name) {
  await client.query('INSERT INTO sync_heads(school_id, sequence) VALUES ($1, 1)', [schoolId]);
  const row = (await client.query(`INSERT INTO sync_records(school_id, entity_type, entity_id, version, payload)
    VALUES ($1, 'school', $1, 1, $2) RETURNING *`, [schoolId, { name }])).rows[0];
  await client.query('INSERT INTO sync_changes(school_id, sequence, record) VALUES ($1, 1, $2)',
    [schoolId, canonical(row, schoolId, 'school', schoolId)]);
}

function changeInput(input, schoolId, deviceId) {
  validate.fields(input, ['protocolVersion', 'change']);
  if (input.protocolVersion !== 1) fail(400, 'UNSUPPORTED_SYNC_PROTOCOL');
  const change = input.change;
  validate.fields(change, ['operationId', 'schoolId', 'deviceId', 'entityType', 'entityId', 'operation', 'baseVersion', 'localRevision', 'payload']);
  const operationId = validate.uuid(change.operationId);
  const entityId = validate.uuid(change.entityId);
  if (validate.uuid(change.schoolId) !== schoolId || validate.uuid(change.deviceId) !== deviceId) fail(403, 'SYNC_SCOPE_MISMATCH');
  if (!ALL_ENTITY_TYPES.includes(change.entityType) || !['upsert', 'delete'].includes(change.operation)) fail(400, 'INVALID_CHANGE');
  if (!Number.isSafeInteger(change.baseVersion) || change.baseVersion < 0 || change.baseVersion >= 2_147_483_647
      || !Number.isSafeInteger(change.localRevision) || change.localRevision < 1) fail(400, 'INVALID_CHANGE');
  let payload = null;
  if (change.entityType === 'school' && (entityId !== schoolId || change.operation !== 'upsert')) fail(400, 'INVALID_SCHOOL_CHANGE');
  if (change.operation === 'delete') {
    if (DOMAIN_TYPES.includes(change.entityType)) fail(400, 'ARCHIVE_DOMAIN_RECORD_INSTEAD');
    if (change.payload !== null) fail(400, 'INVALID_CHANGE');
  } else if (DOMAIN_TYPES.includes(change.entityType)) {
    try { payload = normalizePayload(change.entityType, change.payload); }
    catch (error) { if (error instanceof DomainError) fail(400, error.code); throw error; }
  } else {
    const key = change.entityType === 'school' ? 'name' : 'text';
    validate.fields(change.payload, [key]);
    payload = { [key]: validate.text(change.payload[key], key === 'name' ? 200 : 2000) };
  }
  if(change.entityType === 'attendance' && entityId !== attendanceId(payload.studentId,payload.date)) fail(400,'INVALID_ATTENDANCE_ID');
  if(change.entityType === 'attendanceSettings' && entityId !== schoolId) fail(400,'INVALID_ATTENDANCE_SETTINGS_ID');
  return { operationId, schoolId, deviceId, entityType: change.entityType, entityId, operation: change.operation,
    baseVersion: change.baseVersion, localRevision: change.localRevision, payload };
}

export async function pushChange(client, schoolId, user, deviceId, input) {
  const change = changeInput(input, schoolId, deviceId);
  if (!canWrite(user.role, change.entityType)) fail(403, 'FORBIDDEN');
  // A per-school lock makes cursor allocation follow commit order. A sequence alone would not.
  await client.query('SELECT sequence FROM sync_heads WHERE school_id = $1 FOR UPDATE', [schoolId]);
  const requestHash = createHash('sha256').update(JSON.stringify(change)).digest('hex');
  const receipt = (await client.query('SELECT * FROM sync_receipts WHERE school_id = $1 AND operation_id = $2', [schoolId, change.operationId])).rows[0];
  if (receipt) {
    if (receipt.device_id !== deviceId || receipt.request_hash !== requestHash) fail(409, 'OPERATION_REUSED');
    return receipt.response;
  }
  const current = (await client.query('SELECT * FROM sync_records WHERE school_id = $1 AND entity_type = $2 AND entity_id = $3',
    [schoolId, change.entityType, change.entityId])).rows[0];
  let record = canonical(current, schoolId, change.entityType, change.entityId);
  // A Phase 2 school initialized with the same name may acknowledge the server's initial profile.
  const matchesBootstrap = change.entityType === 'school' && change.baseVersion === 0 && record.version === 1
    && JSON.stringify(change.payload) === JSON.stringify(record.payload);
  let outcome = 'conflict';
  let reason;
  if (change.baseVersion === record.version || matchesBootstrap) {
    outcome = 'accepted';
    if (DOMAIN_TYPES.includes(change.entityType)) {
      try {
        const context = await loadDomainContext(client, schoolId, change.entityType, change.entityId, change.payload);
        validateDomainChange(change.entityType, change.entityId, change.payload, context, current?.payload ?? null);
      } catch (error) {
        if (!(error instanceof DomainError)) throw error;
        outcome = 'rejected'; reason = error.code;
      }
    }
    if (outcome === 'accepted' && !matchesBootstrap) {
      const row = (await client.query(`INSERT INTO sync_records(school_id, entity_type, entity_id, version, deleted, payload)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT(school_id, entity_type, entity_id) DO UPDATE
        SET version = EXCLUDED.version, deleted = EXCLUDED.deleted, payload = EXCLUDED.payload, updated_at = now() RETURNING *`,
      [schoolId, change.entityType, change.entityId, record.version + 1, change.operation === 'delete', change.payload])).rows[0];
      record = canonical(row, schoolId, change.entityType, change.entityId);
      const sequence = (await client.query('UPDATE sync_heads SET sequence = sequence + 1 WHERE school_id = $1 RETURNING sequence::text', [schoolId])).rows[0].sequence;
      await client.query('INSERT INTO sync_changes(school_id, sequence, record, operation_id, device_id) VALUES ($1, $2, $3, $4, $5)',
        [schoolId, sequence, record, change.operationId, deviceId]);
      if (change.entityType === 'school') await client.query('UPDATE schools SET name = $2 WHERE id = $1', [schoolId, change.payload.name]);
      await client.query(`INSERT INTO audit_events(school_id, actor_id, event, entity_id, details) VALUES ($1, $2, 'sync.applied', $3, $4)`,
        [schoolId, user.user_id, change.entityId, { operationId: change.operationId, entityType: change.entityType, version: record.version, deleted: record.deleted }]);
    }
  }
  const response = { protocolVersion: 1, operationId: change.operationId, outcome, record, ...(reason ? { reason } : {}) };
  await client.query('INSERT INTO sync_receipts(school_id, operation_id, device_id, request_hash, response) VALUES ($1, $2, $3, $4, $5)',
    [schoolId, change.operationId, deviceId, requestHash, response]);
  return response;
}

export async function pullChanges(client, schoolId, after, limit) {
  if (typeof after !== 'string' || !/^\d{1,18}$/.test(after) || !Number.isInteger(limit) || limit < 1 || limit > 100) fail(400, 'INVALID_CURSOR_OR_LIMIT');
  const head = (await client.query('SELECT sequence::text FROM sync_heads WHERE school_id = $1 FOR SHARE', [schoolId])).rows[0].sequence;
  if (BigInt(after) > BigInt(head)) fail(400, 'CURSOR_AHEAD');
  const { rows } = await client.query(`SELECT sequence::text, record, operation_id AS "operationId", device_id AS "deviceId"
    FROM sync_changes WHERE school_id = $1 AND sequence > $2 AND sequence <= $3 ORDER BY sync_changes.sequence LIMIT $4`, [schoolId, after, head, limit]);
  const nextCursor = rows.at(-1)?.sequence ?? after;
  return { protocolVersion: 1, changes: rows, nextCursor, hasMore: BigInt(nextCursor) < BigInt(head) };
}

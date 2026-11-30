export const SYNC_INTERVAL_MS = 20_000;
export const SYNC_PROTOCOL_VERSION = 1;
export { isUuid, validateRecord, validateServerOrigin } from './sync.js';

/**
 * Planned wire envelope; runtime validation arrives with the sync API.
 * @typedef {Object} Change
 * @property {string} operationId Stable UUID for retry deduplication.
 * @property {string} schoolId Tenant scope; server verifies membership.
 * @property {string} deviceId Registered origin device.
 * @property {string} entityType Allowlisted record type.
 * @property {string} entityId Client-generated UUID.
 * @property {'upsert'|'delete'} operation Deletes are tombstones.
 * @property {number} baseVersion Server version this edit was based on.
 * @property {Object|null} payload
 */

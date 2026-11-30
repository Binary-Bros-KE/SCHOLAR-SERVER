export interface SyncRecord {
  schoolId: string;
  entityType: 'school' | 'note' | import('./school.js').SchoolEntityType;
  entityId: string;
  version: number;
  deleted: boolean;
  payload: { name: string } | { text: string } | import('./school.js').SchoolPayload | null;
  updatedAt: string | null;
}
export interface WireChange {
  operationId: string;
  schoolId: string;
  deviceId: string;
  entityType: 'school' | 'note' | import('./school.js').SchoolEntityType;
  entityId: string;
  operation: 'upsert' | 'delete';
  baseVersion: number;
  localRevision: number;
  payload: SyncRecord['payload'];
}
export interface PushResponse {
  protocolVersion: 1;
  operationId: string;
  outcome: 'accepted' | 'conflict' | 'rejected';
  reason?: string;
  record: SyncRecord;
}
export interface PullPage {
  protocolVersion: 1;
  changes: { sequence: string; record: SyncRecord; operationId: string | null; deviceId: string | null }[];
  nextCursor: string;
  hasMore: boolean;
  authorization?: { role: import('./server.js').SchoolRole };
}

export interface SyncStorageState { cursor: string; lastSuccessAt: string | null; pending: number; conflicts: number }
export interface LocalSyncRecord extends SyncRecord { localRevision: number }
export interface SyncConflict {
  reason: string;
  operationId: string;
  entityType: string;
  entityId: string;
  local: LocalSyncRecord | null;
  remote: SyncRecord | null;
}

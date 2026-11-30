export declare const SYNC_INTERVAL_MS: 20000;
export declare const SYNC_PROTOCOL_VERSION: 1;
export type * from './server.js';
export type * from './sync-types.js';
export type * from './school.js';
export type * from './workspaces.js';
export type * from './people.js';
export type * from './academics.js';
export type * from './admissions.js';
export declare function isUuid(value: unknown): value is string;
export declare function validateRecord(record: unknown, schoolId: string): import('./sync-types.js').SyncRecord;
export declare function validateServerOrigin(value: string): string;

export interface School {
  id: string;
  name: string;
  serverVersion: number;
  localRevision: number;
  createdAt: string;
  updatedAt: string;
}

export interface LocalIdentity {
  deviceId: string;
  schoolId: string | null;
}

export interface PendingChange {
  sequence: number;
  operationId: string;
  schoolId: string;
  deviceId: string;
  entityType: 'school' | 'note' | import('./school.js').SchoolEntityType;
  entityId: string;
  operation: 'upsert' | 'delete';
  baseVersion: number;
  localRevision: number;
  payload: { name: string } | { text: string } | import('./school.js').SchoolPayload | null;
  createdAt: string;
}

export interface LocalStorageStatus {
  state: 'ready';
  schemaVersion: number;
  pendingChanges: number;
  schoolConfigured: boolean;
}

export interface LocalStore {
  getIdentity(): LocalIdentity;
  getSchool(): School | null;
  initializeSchool(name: string): School;
  renameSchool(name: string): School;
  listPendingChanges(limit?: number): PendingChange[];
  getStatus(): LocalStorageStatus;
  close(): void;
}

export interface SyncLocalStore extends LocalStore {
  saveSchoolRecord(type: import('./school.js').SchoolEntityType, payload: import('./school.js').SchoolPayload, id?: string): import('./sync-types.js').LocalSyncRecord;
  listSchoolRecords(type?: import('./school.js').SchoolEntityType): import('./sync-types.js').LocalSyncRecord[];
  getStudentProfile(id: string): {
    student: import('./sync-types.js').LocalSyncRecord;
    guardians: { link: import('./sync-types.js').LocalSyncRecord; guardian: import('./sync-types.js').LocalSyncRecord | null }[];
    enrollments: { enrollment: import('./sync-types.js').LocalSyncRecord; classroom: import('./sync-types.js').LocalSyncRecord | null; academicYear: import('./sync-types.js').LocalSyncRecord | null }[];
  } | null;
  assertCompatible(schoolId: string, serverOrigin: string): void;
  enrollSchool(input: { schoolId: string; name: string; serverOrigin: string }): School | null;
  getBinding(): { schoolId: string; serverOrigin: string } | null;
  saveNote(text: string, id?: string): import('./sync-types.js').LocalSyncRecord;
  deleteNote(id: string): void;
  listNotes(): import('./sync-types.js').LocalSyncRecord[];
  prepareNextChange(): import('./sync-types.js').WireChange | null;
  applyPushResponse(response: import('./sync-types.js').PushResponse): void;
  applyPullPage(page: import('./sync-types.js').PullPage): void;
  getSyncState(): import('./sync-types.js').SyncStorageState;
  listConflicts(): import('./sync-types.js').SyncConflict[];
  resolveConflict(operationId: string, choice: 'local' | 'remote'): void;
  markSyncSuccess(): void;
}

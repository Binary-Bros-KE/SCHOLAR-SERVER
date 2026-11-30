export type Workspace = "admin" | "tutor" | "student";
export type WorkspaceRole =
  | "super_admin"
  | "registrar"
  | "accountant"
  | "reception"
  | "academic_admin"
  | "auditor"
  | "tutor"
  | "student";
export interface WorkspaceAssignment {
  workspace: Workspace;
  role: WorkspaceRole;
  scopeIds: string[];
}
export interface WorkspaceChoice {
  key: string;
  schoolId: string;
  institution: string;
  workspace: Workspace;
  role: string;
  legacy: boolean;
}
export interface WorkspaceRecord {
  entityType: string;
  entityId: string;
  version: number;
  deleted: boolean;
  payload: Record<string, unknown>;
}
export interface WorkspaceSnapshot {
  snapshotId: string;
  revision: number;
  records: WorkspaceRecord[];
  nextOffset: number;
  hasMore: boolean;
  offlineGrant: { token: string; publicKey: string; keyId: string };
}

-- New scoped workspaces coexist with explicitly retained legacy office access.
ALTER TABLE memberships ADD COLUMN access_revision INTEGER NOT NULL DEFAULT 1 CHECK (access_revision > 0);
ALTER TABLE memberships ADD COLUMN legacy_access BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE invitations ADD COLUMN workspace_payload JSONB;
CREATE TABLE workspace_assignments (
  school_id UUID NOT NULL,
  user_id UUID NOT NULL,
  workspace TEXT NOT NULL CHECK (workspace IN ('admin','tutor','student')),
  role TEXT NOT NULL CHECK (role IN ('super_admin','registrar','accountant','reception','academic_admin','auditor','tutor','student')),
  scope_ids UUID[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (school_id,user_id,workspace),
  FOREIGN KEY (school_id,user_id) REFERENCES memberships(school_id,user_id),
  CHECK ((workspace = 'admin' AND role IN ('super_admin','registrar','accountant','reception','academic_admin','auditor'))
    OR (workspace = 'tutor' AND role = 'tutor') OR (workspace = 'student' AND role = 'student')),
  CHECK (workspace <> 'student' OR cardinality(scope_ids) = 1)
);
CREATE TABLE workspace_snapshots (
  id UUID PRIMARY KEY,
  school_id UUID NOT NULL,
  user_id UUID NOT NULL,
  device_id UUID NOT NULL,
  workspace TEXT NOT NULL,
  revision INTEGER NOT NULL,
  records JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '10 minutes',
  FOREIGN KEY (school_id,user_id) REFERENCES memberships(school_id,user_id)
);
CREATE UNIQUE INDEX student_single_login ON workspace_assignments(school_id,(scope_ids[1])) WHERE workspace='student';
CREATE INDEX workspace_snapshot_expiry ON workspace_snapshots(expires_at);
CREATE TABLE password_recovery (
  token_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '30 minutes',
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX recovery_single_active ON password_recovery(user_id) WHERE consumed_at IS NULL;

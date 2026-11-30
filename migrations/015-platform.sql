ALTER TABLE schools ADD COLUMN status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended'));
ALTER TABLE schools ADD COLUMN lifecycle_version INTEGER NOT NULL DEFAULT 1 CHECK(lifecycle_version>0);
CREATE TABLE platform_operators (
 user_id UUID PRIMARY KEY REFERENCES users(id), active BOOLEAN NOT NULL DEFAULT true,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE platform_onboardings (
 id UUID PRIMARY KEY, school_id UUID NOT NULL UNIQUE, school_name TEXT NOT NULL,
 owner_email TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','activated','revoked')),
 token_hash TEXT NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL,
 created_by UUID NOT NULL REFERENCES platform_operators(user_id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 activated_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX platform_pending_owner_school ON platform_onboardings(owner_email,lower(school_name)) WHERE status='pending';
CREATE TABLE platform_commands (
 operation_id UUID PRIMARY KEY, actor_id UUID NOT NULL REFERENCES users(id), request_hash TEXT NOT NULL, response JSONB NOT NULL
);
CREATE TABLE platform_audit (
 sequence BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 actor_id UUID REFERENCES users(id), event TEXT NOT NULL, subject_id UUID, reason TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TRIGGER platform_audit_append_only BEFORE UPDATE OR DELETE ON platform_audit
FOR EACH ROW EXECUTE FUNCTION scholar_audit_append_only();
CREATE TRIGGER platform_audit_no_truncate BEFORE TRUNCATE ON platform_audit
FOR EACH STATEMENT EXECUTE FUNCTION scholar_audit_append_only();

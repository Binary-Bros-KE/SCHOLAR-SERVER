ALTER TABLE browser_sessions ADD COLUMN mfa_verified_at TIMESTAMPTZ;
CREATE TABLE platform_mfa (
 user_id UUID PRIMARY KEY REFERENCES users(id), secret_encrypted TEXT NOT NULL,
 enrolled_at TIMESTAMPTZ, setup_expires_at TIMESTAMPTZ NOT NULL,
 last_step BIGINT NOT NULL DEFAULT -1, failures INTEGER NOT NULL DEFAULT 0,
 locked_until TIMESTAMPTZ
);
CREATE TABLE platform_mfa_recovery (
 user_id UUID NOT NULL REFERENCES users(id), code_hash TEXT NOT NULL,
 consumed_at TIMESTAMPTZ, PRIMARY KEY(user_id,code_hash)
);
CREATE TABLE account_delivery_limits (
 user_id UUID PRIMARY KEY REFERENCES users(id), requested_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE account_outbox (
 id UUID PRIMARY KEY, recipient TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('owner-activation','staff-activation','student-activation','password-recovery')),
 school_id UUID REFERENCES schools(id), payload_encrypted TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX account_outbox_created ON account_outbox(created_at DESC);

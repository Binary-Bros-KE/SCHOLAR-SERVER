CREATE TABLE browser_sessions (
 token_hash TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE,
 csrf_token TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

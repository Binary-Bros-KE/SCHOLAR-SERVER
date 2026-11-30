CREATE TABLE institution_appearance (
 school_id UUID PRIMARY KEY REFERENCES schools(id), version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 payload JSONB NOT NULL, updated_by UUID NOT NULL REFERENCES users(id), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE appearance_commands (
 school_id UUID NOT NULL REFERENCES schools(id),operation_id UUID NOT NULL,actor_id UUID NOT NULL REFERENCES users(id),request_hash TEXT NOT NULL,response JSONB NOT NULL,
 PRIMARY KEY(school_id,operation_id)
);

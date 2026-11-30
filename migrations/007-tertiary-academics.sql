CREATE TABLE academic_entities (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('campus','department','program','unit','curriculum','year','period','intake','cohort','offering','legacyMap')),
 business_key TEXT NOT NULL, payload JSONB NOT NULL CHECK(jsonb_typeof(payload)='object'),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,id), UNIQUE(school_id,kind,business_key)
);
CREATE INDEX academic_entities_kind ON academic_entities(school_id,kind,id);
CREATE TABLE academic_heads(school_id UUID PRIMARY KEY REFERENCES schools(id),revision BIGINT NOT NULL DEFAULT 0);
CREATE TABLE academic_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(school_id,operation_id)
);

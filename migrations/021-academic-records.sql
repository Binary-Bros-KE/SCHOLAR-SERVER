CREATE TABLE transcript_heads (
 school_id UUID PRIMARY KEY REFERENCES schools(id), next_number BIGINT NOT NULL DEFAULT 1 CHECK(next_number>0)
);
CREATE TABLE academic_transcripts (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, student_id UUID NOT NULL,
 entity_type TEXT NOT NULL DEFAULT 'student' CHECK(entity_type='student'), number TEXT NOT NULL,
 evidence_hash TEXT NOT NULL, snapshot JSONB NOT NULL, reason TEXT NOT NULL,
 issued_by UUID NOT NULL REFERENCES users(id), issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,id), UNIQUE(school_id,number),
 FOREIGN KEY(school_id,entity_type,student_id) REFERENCES sync_records(school_id,entity_type,entity_id)
);
CREATE TABLE transcript_revocations (
 school_id UUID NOT NULL, transcript_id UUID NOT NULL, reason TEXT NOT NULL,
 revoked_by UUID NOT NULL REFERENCES users(id), revoked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,transcript_id), FOREIGN KEY(school_id,transcript_id) REFERENCES academic_transcripts(school_id,id)
);
CREATE TABLE transcript_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, PRIMARY KEY(school_id,operation_id)
);
CREATE TRIGGER academic_transcript_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON academic_transcripts FOR EACH STATEMENT EXECUTE FUNCTION scholar_progression_immutable();
CREATE TRIGGER transcript_revocation_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON transcript_revocations FOR EACH STATEMENT EXECUTE FUNCTION scholar_progression_immutable();
CREATE INDEX academic_transcripts_student ON academic_transcripts(school_id,student_id,issued_at,id);

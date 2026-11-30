CREATE TABLE grading_heads (
 school_id UUID PRIMARY KEY REFERENCES schools(id), revision BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE grading_policies (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL,
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0), status TEXT NOT NULL CHECK(status IN ('draft','published')),
 payload JSONB NOT NULL, created_by UUID NOT NULL REFERENCES users(id),
 published_by UUID REFERENCES users(id), published_at TIMESTAMPTZ,
 PRIMARY KEY(school_id,id),
 CHECK((status='published')=(published_at IS NOT NULL AND published_by IS NOT NULL))
);
CREATE FUNCTION scholar_grading_frozen() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' OR OLD.status='published' THEN
  RAISE EXCEPTION 'Published grading policies are immutable';
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER grading_policy_frozen BEFORE UPDATE OR DELETE ON grading_policies FOR EACH ROW EXECUTE FUNCTION scholar_grading_frozen();
CREATE TRIGGER grading_policy_no_truncate BEFORE TRUNCATE ON grading_policies FOR EACH STATEMENT EXECUTE FUNCTION scholar_progression_immutable();
CREATE TABLE grading_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL,
 actor_id UUID NOT NULL REFERENCES users(id), request_hash TEXT NOT NULL, response JSONB NOT NULL,
 PRIMARY KEY(school_id,operation_id)
);

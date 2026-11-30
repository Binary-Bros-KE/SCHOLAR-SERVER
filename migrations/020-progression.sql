CREATE TABLE progression_decisions (
 school_id UUID NOT NULL REFERENCES schools(id), registration_id UUID NOT NULL, period_id UUID NOT NULL,
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0), decision TEXT NOT NULL CHECK(decision IN ('progress','hold')),
 reason TEXT NOT NULL, evidence_hash TEXT NOT NULL, evidence JSONB NOT NULL,
 decided_by UUID NOT NULL REFERENCES users(id), decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,registration_id,period_id),
 FOREIGN KEY(school_id,registration_id) REFERENCES student_program_registrations(school_id,id),
 FOREIGN KEY(school_id,period_id) REFERENCES academic_entities(school_id,id)
);
CREATE TABLE progression_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, PRIMARY KEY(school_id,operation_id)
);
CREATE TABLE progression_history (
 school_id UUID NOT NULL, registration_id UUID NOT NULL, period_id UUID NOT NULL, version INTEGER NOT NULL,
 decision TEXT NOT NULL, reason TEXT NOT NULL, evidence_hash TEXT NOT NULL, evidence JSONB NOT NULL,
 decided_by UUID NOT NULL REFERENCES users(id), decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,registration_id,period_id,version),
 FOREIGN KEY(school_id,registration_id,period_id) REFERENCES progression_decisions(school_id,registration_id,period_id)
);
CREATE FUNCTION scholar_progression_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'progression history is immutable' USING ERRCODE='23514'; END $$;
CREATE TRIGGER progression_history_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON progression_history FOR EACH STATEMENT EXECUTE FUNCTION scholar_progression_immutable();

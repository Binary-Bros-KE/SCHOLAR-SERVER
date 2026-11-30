CREATE TABLE completion_heads (school_id UUID PRIMARY KEY REFERENCES schools(id), revision BIGINT NOT NULL DEFAULT 0);
CREATE TABLE curriculum_grading_assignments (
 school_id UUID NOT NULL REFERENCES schools(id), curriculum_id UUID NOT NULL, policy_id UUID NOT NULL,
 version INTEGER NOT NULL DEFAULT 1, assigned_by UUID NOT NULL REFERENCES users(id), assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(), reason TEXT NOT NULL,
 PRIMARY KEY(school_id,curriculum_id), FOREIGN KEY(school_id,curriculum_id) REFERENCES academic_entities(school_id,id),
 FOREIGN KEY(school_id,policy_id) REFERENCES grading_policies(school_id,id)
);
CREATE TABLE curriculum_grading_history (
 school_id UUID NOT NULL, curriculum_id UUID NOT NULL, version INTEGER NOT NULL, policy_id UUID NOT NULL,
 assigned_by UUID NOT NULL REFERENCES users(id), assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(), reason TEXT NOT NULL,
 PRIMARY KEY(school_id,curriculum_id,version), FOREIGN KEY(school_id,curriculum_id) REFERENCES curriculum_grading_assignments(school_id,curriculum_id),
 FOREIGN KEY(school_id,policy_id) REFERENCES grading_policies(school_id,id)
);
CREATE TABLE completion_decisions (
 school_id UUID NOT NULL, registration_id UUID NOT NULL, version INTEGER NOT NULL DEFAULT 1,
 decision TEXT NOT NULL CHECK(decision IN ('approve','hold')), reason TEXT NOT NULL,
 evidence_hash TEXT NOT NULL, evidence JSONB NOT NULL, decided_by UUID NOT NULL REFERENCES users(id), decided_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,registration_id), FOREIGN KEY(school_id,registration_id) REFERENCES student_program_registrations(school_id,id)
);
CREATE TABLE completion_history (LIKE completion_decisions INCLUDING DEFAULTS INCLUDING CONSTRAINTS);
ALTER TABLE completion_history ADD PRIMARY KEY(school_id,registration_id,version);
ALTER TABLE completion_history ADD FOREIGN KEY(school_id,registration_id) REFERENCES student_program_registrations(school_id,id);
CREATE TABLE completion_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id), request_hash TEXT NOT NULL, response JSONB NOT NULL,
 PRIMARY KEY(school_id,operation_id)
);
CREATE TRIGGER completion_history_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON completion_history FOR EACH STATEMENT EXECUTE FUNCTION scholar_progression_immutable();
CREATE TRIGGER curriculum_grading_history_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON curriculum_grading_history FOR EACH STATEMENT EXECUTE FUNCTION scholar_progression_immutable();

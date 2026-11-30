CREATE TABLE admission_heads (
 school_id UUID PRIMARY KEY REFERENCES schools(id), revision BIGINT NOT NULL DEFAULT 0,
 next_number BIGINT NOT NULL DEFAULT 1
);
CREATE TABLE admission_policies (
 school_id UUID NOT NULL REFERENCES schools(id), intake_id UUID NOT NULL,
 version INTEGER NOT NULL DEFAULT 1, payload JSONB NOT NULL,
 PRIMARY KEY(school_id,intake_id), FOREIGN KEY(school_id,intake_id) REFERENCES academic_entities(school_id,id)
);
CREATE TABLE admission_applications (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL,
 version INTEGER NOT NULL DEFAULT 1, payload JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,id)
);
CREATE TABLE admission_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, PRIMARY KEY(school_id,operation_id)
);
CREATE TABLE student_program_registrations (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, application_id UUID NOT NULL,
 student_id UUID NOT NULL, intake_id UUID NOT NULL, program_id UUID NOT NULL, curriculum_id UUID NOT NULL,
 cohort_id UUID, admission_number TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending_registration' CHECK(status='pending_registration'),
 admitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,id), UNIQUE(school_id,application_id), UNIQUE(school_id,student_id,intake_id),
 FOREIGN KEY(school_id,application_id) REFERENCES admission_applications(school_id,id),
 FOREIGN KEY(school_id,intake_id) REFERENCES academic_entities(school_id,id),
 FOREIGN KEY(school_id,program_id) REFERENCES academic_entities(school_id,id),
 FOREIGN KEY(school_id,curriculum_id) REFERENCES academic_entities(school_id,id),
 FOREIGN KEY(school_id,cohort_id) REFERENCES academic_entities(school_id,id)
);

ALTER TABLE student_program_registrations DROP CONSTRAINT student_program_registrations_status_check;
ALTER TABLE student_program_registrations ADD CONSTRAINT student_program_registrations_status_check CHECK(status IN ('pending_registration','active','withdrawn','transferred'));
ALTER TABLE student_program_registrations ALTER COLUMN application_id DROP NOT NULL;
ALTER TABLE student_program_registrations ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE student_program_registrations ADD COLUMN history JSONB NOT NULL DEFAULT '[]';
ALTER TABLE student_program_registrations ADD COLUMN previous_registration_id UUID;
ALTER TABLE student_program_registrations ADD FOREIGN KEY(school_id,previous_registration_id) REFERENCES student_program_registrations(school_id,id);
CREATE TABLE student_profiles (
 school_id UUID NOT NULL REFERENCES schools(id), student_id UUID NOT NULL, entity_type TEXT NOT NULL DEFAULT 'student' CHECK(entity_type='student'),
 version INTEGER NOT NULL DEFAULT 1, payload JSONB NOT NULL,
 PRIMARY KEY(school_id,student_id),
 FOREIGN KEY(school_id,entity_type,student_id) REFERENCES sync_records(school_id,entity_type,entity_id)
);
CREATE TABLE registration_heads (school_id UUID PRIMARY KEY REFERENCES schools(id), revision BIGINT NOT NULL DEFAULT 0);
CREATE TABLE registration_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, PRIMARY KEY(school_id,operation_id)
);
CREATE TABLE course_registrations (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, registration_id UUID NOT NULL,
 student_id UUID NOT NULL, offering_id UUID NOT NULL, unit_id UUID NOT NULL, period_id UUID NOT NULL,
 status TEXT NOT NULL CHECK(status IN ('registered','withdrawn')), version INTEGER NOT NULL DEFAULT 1, history JSONB NOT NULL,
 PRIMARY KEY(school_id,id), UNIQUE(school_id,registration_id,offering_id),
 FOREIGN KEY(school_id,registration_id) REFERENCES student_program_registrations(school_id,id),
 FOREIGN KEY(school_id,offering_id) REFERENCES academic_entities(school_id,id),
 FOREIGN KEY(school_id,unit_id) REFERENCES academic_entities(school_id,id),
 FOREIGN KEY(school_id,period_id) REFERENCES academic_entities(school_id,id)
);
CREATE UNIQUE INDEX student_unit_once_per_period ON course_registrations(school_id,student_id,unit_id,period_id) WHERE status='registered';
CREATE INDEX offering_seat_count ON course_registrations(school_id,offering_id) WHERE status='registered';
CREATE TABLE student_prior_learning (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, registration_id UUID NOT NULL,
 unit_id UUID NOT NULL, version INTEGER NOT NULL DEFAULT 1, valid BOOLEAN NOT NULL DEFAULT TRUE, payload JSONB NOT NULL, history JSONB NOT NULL,
 PRIMARY KEY(school_id,id), FOREIGN KEY(school_id,registration_id) REFERENCES student_program_registrations(school_id,id),
 FOREIGN KEY(school_id,unit_id) REFERENCES academic_entities(school_id,id)
);
CREATE UNIQUE INDEX verified_prior_unit ON student_prior_learning(school_id,registration_id,unit_id) WHERE valid;

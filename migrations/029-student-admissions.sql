-- One-form student admission: creates the student, enrolls them in a course and keeps the
-- admission details (contacts, emergency contact, upfront payment) with the admission.
CREATE TABLE student_admissions (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, student_id UUID NOT NULL,
 entity_type TEXT NOT NULL DEFAULT 'student' CHECK(entity_type='student'), enrollment_id UUID NOT NULL,
 academic_year INTEGER NOT NULL CHECK(academic_year BETWEEN 2000 AND 2200), payload JSONB NOT NULL,
 created_by UUID NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,id), UNIQUE(school_id,student_id),
 FOREIGN KEY(school_id,entity_type,student_id) REFERENCES sync_records(school_id,entity_type,entity_id),
 FOREIGN KEY(school_id,enrollment_id) REFERENCES course_enrollments(school_id,id)
);
CREATE INDEX student_admissions_recent ON student_admissions(school_id,created_at DESC);
CREATE TABLE student_admission_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, PRIMARY KEY(school_id,operation_id)
);
ALTER TABLE student_admissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_admission_commands ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON student_admissions TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON student_admission_commands TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

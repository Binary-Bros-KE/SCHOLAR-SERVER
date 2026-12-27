-- Institution courses with their own exam scheme. Students enrolled in a course are graded
-- only on that course's exams, weighted by the course's current scheme.
CREATE TABLE courses (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')), payload JSONB NOT NULL,
 created_by UUID NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,id)
);
CREATE UNIQUE INDEX course_active_name ON courses(school_id,lower(payload->>'name')) WHERE status='active';
CREATE TABLE course_enrollments (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, course_id UUID NOT NULL, student_id UUID NOT NULL,
 entity_type TEXT NOT NULL DEFAULT 'student' CHECK(entity_type='student'), version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','withdrawn')),
 enrolled_by UUID NOT NULL REFERENCES users(id), enrolled_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,id),
 FOREIGN KEY(school_id,course_id) REFERENCES courses(school_id,id),
 FOREIGN KEY(school_id,entity_type,student_id) REFERENCES sync_records(school_id,entity_type,entity_id)
);
CREATE UNIQUE INDEX course_enrollment_live ON course_enrollments(school_id,course_id,student_id) WHERE status='active';
CREATE INDEX course_enrollment_course ON course_enrollments(school_id,course_id);
CREATE TABLE course_results (
 school_id UUID NOT NULL, enrollment_id UUID NOT NULL, exam_id UUID NOT NULL,
 score NUMERIC(5,2) NOT NULL CHECK(score>=0 AND score<=100),
 recorded_by UUID NOT NULL REFERENCES users(id), recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,enrollment_id,exam_id),
 FOREIGN KEY(school_id,enrollment_id) REFERENCES course_enrollments(school_id,id)
);
CREATE TABLE course_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, PRIMARY KEY(school_id,operation_id)
);
ALTER TABLE courses ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_enrollments ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE course_commands ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON courses TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON course_enrollments TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON course_results TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON course_commands TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

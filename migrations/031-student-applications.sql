CREATE TABLE student_applications (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL,
 operation_id UUID NOT NULL, request_hash TEXT NOT NULL,
 course_id UUID NOT NULL, course_name TEXT NOT NULL, payload JSONB NOT NULL,
 status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,id), UNIQUE(school_id,operation_id),
 FOREIGN KEY(school_id,course_id) REFERENCES courses(school_id,id)
);
CREATE INDEX student_applications_recent ON student_applications(school_id,created_at DESC,id DESC);
ALTER TABLE student_applications ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON student_applications TO scholar_tenant
 USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

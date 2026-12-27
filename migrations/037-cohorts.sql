-- Cohorts group students of one course who learn together, with a tutor and a timetable.
-- Membership history is kept: a student joins, and later leaves (removed or transferred).
-- A student is in at most one current cohort per course.
CREATE TABLE cohorts (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL,
 course_id UUID NOT NULL, name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
 tutor_employee_id UUID,
 schedule JSONB NOT NULL,
 start_date DATE, end_date DATE, capacity INTEGER CHECK (capacity IS NULL OR capacity BETWEEN 1 AND 10000),
 status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
 version INTEGER NOT NULL DEFAULT 1 CHECK (version>0),
 created_by UUID NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY (school_id,id),
 FOREIGN KEY (school_id,course_id) REFERENCES courses(school_id,id),
 FOREIGN KEY (school_id,tutor_employee_id) REFERENCES employees(school_id,id),
 CHECK (end_date IS NULL OR start_date IS NULL OR end_date>=start_date)
);
CREATE UNIQUE INDEX cohort_active_name ON cohorts(school_id,lower(name)) WHERE status='active';
CREATE INDEX cohort_course ON cohorts(school_id,course_id);
CREATE TABLE cohort_members (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL,
 cohort_id UUID NOT NULL, course_id UUID NOT NULL,
 student_id UUID NOT NULL, entity_type TEXT NOT NULL DEFAULT 'student' CHECK (entity_type='student'),
 joined_at TIMESTAMPTZ NOT NULL DEFAULT now(), added_by UUID NOT NULL REFERENCES users(id),
 left_at TIMESTAMPTZ, left_reason TEXT CHECK (left_reason IN ('removed','transferred')),
 transferred_to UUID, removed_by UUID REFERENCES users(id),
 PRIMARY KEY (school_id,id),
 FOREIGN KEY (school_id,cohort_id) REFERENCES cohorts(school_id,id),
 FOREIGN KEY (school_id,entity_type,student_id) REFERENCES sync_records(school_id,entity_type,entity_id),
 CHECK ((left_at IS NULL) = (left_reason IS NULL))
);
CREATE UNIQUE INDEX cohort_member_current ON cohort_members(school_id,course_id,student_id) WHERE left_at IS NULL;
CREATE INDEX cohort_member_cohort ON cohort_members(school_id,cohort_id) WHERE left_at IS NULL;
CREATE TABLE cohort_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY (school_id,operation_id)
);
ALTER TABLE cohorts ENABLE ROW LEVEL SECURITY;
ALTER TABLE cohort_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE cohort_commands ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cohorts TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON cohort_members TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON cohort_commands TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

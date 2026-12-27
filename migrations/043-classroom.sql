-- The classroom: what a cohort's tutor plans and records, and what its students see.
-- Lessons are planned class sessions; attendance is taken per lesson.
-- Quizzes belong to a cohort; each student submits once, choice questions mark themselves
-- and the tutor marks written answers, then releases results.
CREATE TABLE cohort_lessons (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, cohort_id UUID NOT NULL,
 lesson_date DATE NOT NULL, start_time TIME NOT NULL, end_time TIME NOT NULL CHECK (end_time>start_time),
 topic TEXT NOT NULL DEFAULT '' CHECK (length(topic)<=160), notes TEXT NOT NULL DEFAULT '' CHECK (length(notes)<=4000),
 status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','taught','cancelled')),
 attendance_taken_at TIMESTAMPTZ,
 version INTEGER NOT NULL DEFAULT 1 CHECK (version>0),
 created_by UUID NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY (school_id,id),
 FOREIGN KEY (school_id,cohort_id) REFERENCES cohorts(school_id,id)
);
CREATE INDEX cohort_lesson_day ON cohort_lessons(school_id,cohort_id,lesson_date);
CREATE TABLE lesson_attendance (
 school_id UUID NOT NULL REFERENCES schools(id), lesson_id UUID NOT NULL,
 student_id UUID NOT NULL, entity_type TEXT NOT NULL DEFAULT 'student' CHECK (entity_type='student'),
 status TEXT NOT NULL CHECK (status IN ('present','late','absent','excused')),
 recorded_by UUID NOT NULL REFERENCES users(id), recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY (school_id,lesson_id,student_id),
 FOREIGN KEY (school_id,lesson_id) REFERENCES cohort_lessons(school_id,id) ON DELETE CASCADE,
 FOREIGN KEY (school_id,entity_type,student_id) REFERENCES sync_records(school_id,entity_type,entity_id)
);
CREATE INDEX lesson_attendance_student ON lesson_attendance(school_id,student_id);
CREATE TABLE cohort_quizzes (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, cohort_id UUID NOT NULL,
 title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 120), instructions TEXT NOT NULL DEFAULT '' CHECK (length(instructions)<=2000),
 questions JSONB NOT NULL, total_points INTEGER NOT NULL CHECK (total_points>0),
 opens_at TIMESTAMPTZ, due_at TIMESTAMPTZ,
 status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','closed')),
 results_released BOOLEAN NOT NULL DEFAULT false,
 version INTEGER NOT NULL DEFAULT 1 CHECK (version>0),
 created_by UUID NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY (school_id,id),
 FOREIGN KEY (school_id,cohort_id) REFERENCES cohorts(school_id,id),
 CHECK (due_at IS NULL OR opens_at IS NULL OR due_at>opens_at)
);
CREATE INDEX cohort_quiz_cohort ON cohort_quizzes(school_id,cohort_id);
CREATE TABLE quiz_submissions (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, quiz_id UUID NOT NULL,
 student_id UUID NOT NULL, entity_type TEXT NOT NULL DEFAULT 'student' CHECK (entity_type='student'),
 answers JSONB NOT NULL, marks JSONB NOT NULL DEFAULT '{}', feedback TEXT NOT NULL DEFAULT '' CHECK (length(feedback)<=2000),
 score NUMERIC(7,2), status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','marked')),
 submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(), marked_by UUID REFERENCES users(id), marked_at TIMESTAMPTZ,
 version INTEGER NOT NULL DEFAULT 1 CHECK (version>0),
 PRIMARY KEY (school_id,id),
 UNIQUE (school_id,quiz_id,student_id),
 FOREIGN KEY (school_id,quiz_id) REFERENCES cohort_quizzes(school_id,id) ON DELETE CASCADE,
 FOREIGN KEY (school_id,entity_type,student_id) REFERENCES sync_records(school_id,entity_type,entity_id)
);
CREATE TABLE classroom_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY (school_id,operation_id)
);
ALTER TABLE cohort_lessons ENABLE ROW LEVEL SECURITY;
ALTER TABLE lesson_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE cohort_quizzes ENABLE ROW LEVEL SECURITY;
ALTER TABLE quiz_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE classroom_commands ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cohort_lessons TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON lesson_attendance TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON cohort_quizzes TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON quiz_submissions TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON classroom_commands TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

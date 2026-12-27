-- Timed quizzes: a quiz can give each student a number of minutes from when they press Start.
-- The start is recorded on the server, so closing the page does not stop the clock.
ALTER TABLE cohort_quizzes ADD COLUMN time_limit_minutes INTEGER CHECK (time_limit_minutes BETWEEN 1 AND 600);
CREATE TABLE quiz_attempts (
  school_id UUID NOT NULL REFERENCES schools(id),
  quiz_id UUID NOT NULL,
  student_id UUID NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'student' CHECK (entity_type='student'),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, quiz_id, student_id),
  FOREIGN KEY (school_id, quiz_id) REFERENCES cohort_quizzes(school_id, id) ON DELETE CASCADE,
  FOREIGN KEY (school_id, entity_type, student_id) REFERENCES sync_records(school_id, entity_type, entity_id)
);
ALTER TABLE quiz_attempts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON quiz_attempts TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

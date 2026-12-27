-- Graduation: a student completes their course, gets a numbered certificate and joins the alumni.
-- One live graduation per course enrolment; a revoked one stays on record with who, when and why.
-- The student's name, course and score are kept as they were on the day, like a printed certificate.
CREATE TABLE graduations (
  school_id UUID NOT NULL REFERENCES schools(id),
  id UUID NOT NULL,
  student_id UUID NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'student' CHECK (entity_type='student'),
  enrollment_id UUID NOT NULL,
  course_id UUID NOT NULL,
  cohort_id UUID,
  certificate_number TEXT NOT NULL,
  graduated_on DATE NOT NULL,
  final_score NUMERIC(5,2),
  payload JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'graduated' CHECK (status IN ('graduated','revoked')),
  revoked_at TIMESTAMPTZ,
  revoked_by UUID REFERENCES users(id),
  revoke_reason TEXT,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (school_id, id),
  UNIQUE (school_id, certificate_number),
  FOREIGN KEY (school_id, enrollment_id) REFERENCES course_enrollments(school_id, id),
  FOREIGN KEY (school_id, course_id) REFERENCES courses(school_id, id),
  FOREIGN KEY (school_id, entity_type, student_id) REFERENCES sync_records(school_id, entity_type, entity_id),
  CHECK ((status='revoked') = (revoked_at IS NOT NULL))
);
CREATE UNIQUE INDEX graduation_live ON graduations(school_id, enrollment_id) WHERE status='graduated';
CREATE INDEX graduation_recent ON graduations(school_id, graduated_on DESC);
CREATE INDEX graduation_student ON graduations(school_id, student_id);
CREATE TABLE certificate_heads (
  school_id UUID PRIMARY KEY REFERENCES schools(id),
  next_number BIGINT NOT NULL DEFAULT 1
);
CREATE TABLE graduation_commands (
  school_id UUID NOT NULL REFERENCES schools(id),
  operation_id UUID NOT NULL,
  actor_id UUID NOT NULL REFERENCES users(id),
  request_hash TEXT NOT NULL,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, operation_id)
);
ALTER TABLE graduations ENABLE ROW LEVEL SECURITY;
ALTER TABLE certificate_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE graduation_commands ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON graduations TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON certificate_heads TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON graduation_commands TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

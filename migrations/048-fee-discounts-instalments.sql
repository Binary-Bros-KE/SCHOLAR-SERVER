-- Fee discounts (scholarship, sibling, staff…) reduce what a student owes; a cancelled one stays on
-- record with who, when and why. An instalment plan splits the fee into dated amounts, so the office
-- can see who is behind on a due date, not only who has a balance. A new plan replaces the old one.
CREATE TABLE fee_discounts (
  school_id UUID NOT NULL REFERENCES schools(id),
  id UUID NOT NULL,
  student_id UUID NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'student' CHECK (entity_type='student'),
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 200),
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  cancelled_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES users(id),
  cancel_reason TEXT,
  PRIMARY KEY (school_id, id),
  FOREIGN KEY (school_id, entity_type, student_id) REFERENCES sync_records(school_id, entity_type, entity_id),
  CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL))
);
CREATE INDEX fee_discount_student ON fee_discounts(school_id, student_id) WHERE cancelled_at IS NULL;
CREATE TABLE fee_instalments (
  school_id UUID NOT NULL REFERENCES schools(id),
  student_id UUID NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'student' CHECK (entity_type='student'),
  position SMALLINT NOT NULL CHECK (position BETWEEN 1 AND 24),
  due_on DATE NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, student_id, position),
  FOREIGN KEY (school_id, entity_type, student_id) REFERENCES sync_records(school_id, entity_type, entity_id)
);
ALTER TABLE fee_discounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE fee_instalments ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON fee_discounts TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON fee_instalments TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

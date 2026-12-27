-- Password recovery codes are emailed through the institution's own mail settings; the outbox
-- records when each was sent, or why it could not be.
ALTER TABLE account_outbox ADD COLUMN sent_at TIMESTAMPTZ;
ALTER TABLE account_outbox ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE account_outbox ADD COLUMN last_error TEXT;
CREATE INDEX account_outbox_due ON account_outbox(created_at) WHERE sent_at IS NULL;

-- A profile photo per person, resized in the browser to a small JPEG/PNG/WebP data URL.
ALTER TABLE users ADD COLUMN photo TEXT CHECK (photo IS NULL OR length(photo) <= 200000);

-- In-app notifications: what changed for this person (a quiz published, results released,
-- a fee payment recorded, a certificate issued). Read ones are kept for a while, then pruned.
CREATE TABLE notifications (
  school_id UUID NOT NULL REFERENCES schools(id),
  id UUID NOT NULL,
  user_id UUID NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  title TEXT NOT NULL CHECK (length(title) <= 200),
  body TEXT NOT NULL DEFAULT '' CHECK (length(body) <= 1000),
  page TEXT,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, id)
);
CREATE INDEX notifications_user ON notifications(school_id, user_id, created_at DESC);
CREATE INDEX notifications_unread ON notifications(school_id, user_id) WHERE read_at IS NULL;

-- Documents kept on a student's record: ID copy, certificates, sponsor letters.
CREATE TABLE student_documents (
  school_id UUID NOT NULL REFERENCES schools(id),
  id UUID NOT NULL,
  student_id UUID NOT NULL,
  entity_type TEXT NOT NULL DEFAULT 'student' CHECK (entity_type='student'),
  kind TEXT NOT NULL CHECK (kind IN ('national_id','birth_certificate','academic_certificate','passport_photo','sponsor_letter','medical','other')),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  content_type TEXT NOT NULL CHECK (content_type IN ('application/pdf','image/jpeg','image/png','image/webp')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 3145728),
  data BYTEA NOT NULL,
  uploaded_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ,
  deleted_by UUID REFERENCES users(id),
  PRIMARY KEY (school_id, id),
  FOREIGN KEY (school_id, entity_type, student_id) REFERENCES sync_records(school_id, entity_type, entity_id)
);
CREATE INDEX student_documents_student ON student_documents(school_id, student_id, created_at DESC) WHERE deleted_at IS NULL;

ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE student_documents ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON notifications TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON student_documents TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

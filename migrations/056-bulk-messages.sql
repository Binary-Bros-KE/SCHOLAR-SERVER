-- Messages also go to the student's app (bell and push), and to many students at once from
-- Communications. A bulk send is a batch; each student gets their own personalised row, and
-- its email waits as 'queued' until the mail sender delivers it.
CREATE TABLE message_batches (
  school_id UUID NOT NULL REFERENCES schools(id),
  id UUID NOT NULL,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  email BOOLEAN NOT NULL,
  app BOOLEAN NOT NULL,
  audience JSONB NOT NULL,
  total INTEGER NOT NULL CHECK (total >= 0),
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, id)
);
ALTER TABLE message_batches ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON message_batches TO scholar_tenant
  USING (school_id = scholar_current_school()) WITH CHECK (school_id = scholar_current_school());

ALTER TABLE student_messages
  DROP CONSTRAINT student_messages_channel_check,
  ADD CONSTRAINT student_messages_channel_check CHECK (channel IN ('email','whatsapp','app')),
  DROP CONSTRAINT student_messages_status_check,
  ADD CONSTRAINT student_messages_status_check CHECK (status IN ('queued','sent','failed','opened')),
  -- An app-only message has no address.
  DROP CONSTRAINT student_messages_recipient_check,
  ADD CONSTRAINT student_messages_recipient_check CHECK (length(recipient) <= 254),
  ADD COLUMN in_app BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN read_at TIMESTAMPTZ,
  ADD COLUMN batch_id UUID,
  ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN next_attempt_at TIMESTAMPTZ;
CREATE INDEX student_messages_queued ON student_messages(next_attempt_at) WHERE status = 'queued';
CREATE INDEX student_messages_batch ON student_messages(school_id, batch_id) WHERE batch_id IS NOT NULL;

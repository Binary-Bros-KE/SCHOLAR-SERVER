-- Direct messages to a student, applicant or graduate (email sent by the institution's own mail
-- server, or WhatsApp opened on the sender's computer), and public links to fee receipts.

-- Each message staff send or open, with what was said and whether email delivery worked.
CREATE TABLE student_messages (
  school_id UUID NOT NULL REFERENCES schools(id),
  id UUID NOT NULL,
  subject_type TEXT NOT NULL CHECK (subject_type IN ('student','application')),
  subject_id UUID NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('email','whatsapp')),
  kind TEXT NOT NULL CHECK (kind IN ('acknowledgement','admission','reminder','statement','receipt','custom')),
  recipient TEXT NOT NULL CHECK (length(recipient) BETWEEN 3 AND 254),
  title TEXT NOT NULL DEFAULT '' CHECK (length(title) <= 200),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 10000),
  status TEXT NOT NULL CHECK (status IN ('sent','failed','opened')),
  error TEXT,
  sent_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, id)
);
CREATE INDEX student_messages_subject ON student_messages(school_id, subject_type, subject_id, created_at DESC);

-- A receipt link carries a random token; only its hash is kept. Anyone with the link sees that
-- one receipt, which is what a payer needs to keep or print it.
CREATE TABLE receipt_links (
  token_hash TEXT PRIMARY KEY,
  school_id UUID NOT NULL REFERENCES schools(id),
  transaction_id UUID NOT NULL,
  created_by UUID NOT NULL REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX receipt_links_transaction ON receipt_links(school_id, transaction_id);

ALTER TABLE student_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON student_messages TO scholar_tenant
  USING (school_id = scholar_current_school()) WITH CHECK (school_id = scholar_current_school());
ALTER TABLE receipt_links ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON receipt_links TO scholar_tenant
  USING (school_id = scholar_current_school()) WITH CHECK (school_id = scholar_current_school());

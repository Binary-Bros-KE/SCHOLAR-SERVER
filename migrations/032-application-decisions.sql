-- Applications move new -> acknowledged -> admitted, or to rejected with a reason.
-- Acknowledging and rejecting email the applicant through the institution's own mail server.
ALTER TABLE student_applications DROP CONSTRAINT student_applications_status_check;
ALTER TABLE student_applications ADD CONSTRAINT student_applications_status_check
 CHECK (status IN ('new','acknowledged','admitted','rejected'));
ALTER TABLE student_applications
 ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 ADD COLUMN decision JSONB NOT NULL DEFAULT '{}',
 ADD COLUMN student_id UUID,
 ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX student_applications_status ON student_applications(school_id,status,created_at DESC);
CREATE TABLE student_application_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL,
 actor_id UUID NOT NULL REFERENCES users(id), request_hash TEXT NOT NULL, response JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,operation_id)
);
-- The deposit an applicant pays to be admitted, and the institution's outgoing mail server.
-- The mail password is sealed with the server's account key and never returned to clients.
CREATE TABLE institution_admission_settings (
 school_id UUID PRIMARY KEY REFERENCES schools(id), version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 payload JSONB NOT NULL, mail_password_sealed TEXT,
 updated_by UUID NOT NULL REFERENCES users(id), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE application_emails (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, application_id UUID NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('acknowledged','rejected')),
 recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','sent','failed')),
 attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT,
 next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ,
 PRIMARY KEY(school_id,id),
 FOREIGN KEY(school_id,application_id) REFERENCES student_applications(school_id,id)
);
CREATE INDEX application_emails_due ON application_emails(next_attempt_at) WHERE status='queued';
CREATE INDEX application_emails_application ON application_emails(school_id,application_id,created_at DESC);
ALTER TABLE student_application_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_admission_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE application_emails ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON student_application_commands TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON institution_admission_settings TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON application_emails TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

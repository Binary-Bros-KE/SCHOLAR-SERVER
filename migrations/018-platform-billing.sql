CREATE TABLE platform_invoices (
 id UUID PRIMARY KEY, school_id UUID NOT NULL REFERENCES schools(id),
 plan_id UUID NOT NULL REFERENCES platform_plans(id), plan_version INTEGER NOT NULL,
 plan_name TEXT NOT NULL, amount_minor BIGINT NOT NULL CHECK(amount_minor BETWEEN 0 AND 999999999999),
 currency TEXT NOT NULL CHECK(currency ~ '^[A-Z]{3}$'), interval_months INTEGER NOT NULL,
 starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL, CHECK(ends_at>starts_at),
 grace_days INTEGER NOT NULL CHECK(grace_days BETWEEN 0 AND 30),
 subscription_version INTEGER NOT NULL CHECK(subscription_version>=0),
 actor_id UUID NOT NULL REFERENCES users(id), reason TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE platform_invoice_voids (
 invoice_id UUID PRIMARY KEY REFERENCES platform_invoices(id),
 actor_id UUID NOT NULL REFERENCES users(id), reason TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE platform_payments (
 id UUID PRIMARY KEY, invoice_id UUID NOT NULL REFERENCES platform_invoices(id),
 amount_minor BIGINT NOT NULL CHECK(amount_minor BETWEEN 1 AND 999999999999),
 method TEXT NOT NULL CHECK(method IN ('bank','mobile_money','cash','other')),
 reference TEXT NOT NULL CHECK(length(reference) BETWEEN 1 AND 200),
 received_at TIMESTAMPTZ NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 reason TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(method,reference)
);
CREATE TABLE platform_payment_reversals (
 payment_id UUID PRIMARY KEY REFERENCES platform_payments(id),
 actor_id UUID NOT NULL REFERENCES users(id), reason TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE platform_licences (
 id UUID PRIMARY KEY, invoice_id UUID NOT NULL REFERENCES platform_invoices(id),
 token_hash TEXT NOT NULL UNIQUE, expires_at TIMESTAMPTZ NOT NULL,
 actor_id UUID NOT NULL REFERENCES users(id), reason TEXT NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), revoked_at TIMESTAMPTZ,
 redeemed_at TIMESTAMPTZ, redeemed_by UUID REFERENCES users(id),
 CHECK(redeemed_at IS NULL OR revoked_at IS NULL)
);
CREATE UNIQUE INDEX platform_invoice_pending_licence ON platform_licences(invoice_id) WHERE revoked_at IS NULL AND redeemed_at IS NULL;
CREATE UNIQUE INDEX platform_invoice_redeemed_licence ON platform_licences(invoice_id) WHERE redeemed_at IS NOT NULL;
CREATE INDEX platform_invoice_school ON platform_invoices(school_id);
CREATE INDEX platform_payment_invoice ON platform_payments(invoice_id);
DO $$ DECLARE tab TEXT; BEGIN
 FOREACH tab IN ARRAY ARRAY['platform_invoices','platform_invoice_voids','platform_payments','platform_payment_reversals'] LOOP
  EXECUTE format('CREATE TRIGGER immutable_rows BEFORE UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION scholar_audit_append_only()',tab);
  EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION scholar_audit_append_only()',tab);
 END LOOP;
END $$;

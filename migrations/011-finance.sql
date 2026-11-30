CREATE TABLE finance_heads (
 school_id UUID PRIMARY KEY REFERENCES schools(id), revision BIGINT NOT NULL DEFAULT 0,
 next_invoice BIGINT NOT NULL DEFAULT 1, next_receipt BIGINT NOT NULL DEFAULT 1
);
CREATE TABLE finance_fees (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 payload JSONB NOT NULL, PRIMARY KEY(school_id,id)
);
CREATE UNIQUE INDEX registration_student_reference ON student_program_registrations(school_id,id,student_id);
CREATE TABLE finance_invoices (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, student_id UUID NOT NULL,
 registration_id UUID NOT NULL, fee_id UUID NOT NULL, fee_version INTEGER NOT NULL, period_id UUID NOT NULL,
 number TEXT NOT NULL, amount_minor BIGINT NOT NULL CHECK(amount_minor>0 AND amount_minor<=1000000000000),
 status TEXT NOT NULL DEFAULT 'issued' CHECK(status IN ('issued','reversed')), version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 payload JSONB NOT NULL, issued_on DATE NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,id), UNIQUE(school_id,number), UNIQUE(school_id,id,student_id),
 FOREIGN KEY(school_id,registration_id,student_id) REFERENCES student_program_registrations(school_id,id,student_id),
 FOREIGN KEY(school_id,fee_id) REFERENCES finance_fees(school_id,id),
 FOREIGN KEY(school_id,period_id) REFERENCES academic_entities(school_id,id)
);
CREATE UNIQUE INDEX one_current_fee_bill ON finance_invoices(school_id,registration_id,period_id,fee_id) WHERE status='issued';
CREATE TABLE finance_payments (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, student_id UUID NOT NULL,
 entity_type TEXT NOT NULL DEFAULT 'student' CHECK(entity_type='student'),
 number TEXT NOT NULL, amount_minor BIGINT NOT NULL CHECK(amount_minor>0 AND amount_minor<=1000000000000),
 method TEXT NOT NULL CHECK(method IN ('cash','bank','mobile_money')), reference TEXT NOT NULL,
 paid_on DATE NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'posted' CHECK(status IN ('posted','reversed')),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,id), UNIQUE(school_id,number), UNIQUE(school_id,method,reference), UNIQUE(school_id,id,student_id),
 FOREIGN KEY(school_id,entity_type,student_id) REFERENCES sync_records(school_id,entity_type,entity_id)
);
CREATE TABLE finance_allocations (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, student_id UUID NOT NULL,
 payment_id UUID NOT NULL, invoice_id UUID NOT NULL, amount_minor BIGINT NOT NULL CHECK(amount_minor>0 AND amount_minor<=1000000000000),
 status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','voided')), version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 reason TEXT NOT NULL, created_by UUID NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 void_reason TEXT, voided_by UUID REFERENCES users(id), voided_at TIMESTAMPTZ,
 PRIMARY KEY(school_id,id),
 FOREIGN KEY(school_id,payment_id,student_id) REFERENCES finance_payments(school_id,id,student_id),
 FOREIGN KEY(school_id,invoice_id,student_id) REFERENCES finance_invoices(school_id,id,student_id)
);
CREATE INDEX finance_invoice_allocated ON finance_allocations(school_id,invoice_id) WHERE status='active';
CREATE INDEX finance_payment_allocated ON finance_allocations(school_id,payment_id) WHERE status='active';
CREATE TABLE finance_journals (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL, student_id UUID NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('invoice','payment','invoice_reversal','payment_reversal')), source_id UUID NOT NULL,
 reverses_id UUID, entry_date DATE NOT NULL, description TEXT NOT NULL, created_by UUID NOT NULL REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), posting_order BIGSERIAL NOT NULL,
 PRIMARY KEY(school_id,id), UNIQUE(school_id,kind,source_id), UNIQUE(school_id,reverses_id),
 FOREIGN KEY(school_id,reverses_id) REFERENCES finance_journals(school_id,id)
);
CREATE TABLE finance_entries (
 school_id UUID NOT NULL, journal_id UUID NOT NULL, account TEXT NOT NULL CHECK(account IN ('student_control','fee_income','cash','bank','mobile_money')),
 movement_minor BIGINT NOT NULL CHECK(movement_minor<>0 AND movement_minor BETWEEN -1000000000000 AND 1000000000000),
 PRIMARY KEY(school_id,journal_id,account), FOREIGN KEY(school_id,journal_id) REFERENCES finance_journals(school_id,id)
);
CREATE TABLE finance_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, PRIMARY KEY(school_id,operation_id)
);
CREATE FUNCTION scholar_finance_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE target UUID; row_count BIGINT; balance NUMERIC;
BEGIN
 IF TG_TABLE_NAME='finance_journals' THEN target:=NEW.id; ELSE target:=NEW.journal_id; END IF;
 SELECT count(*),COALESCE(sum(movement_minor),0) INTO row_count,balance FROM finance_entries WHERE school_id=NEW.school_id AND journal_id=target;
 IF row_count<2 OR balance<>0 THEN RAISE EXCEPTION 'unbalanced finance journal' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER finance_journal_balanced AFTER INSERT ON finance_journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION scholar_finance_balanced();
CREATE CONSTRAINT TRIGGER finance_entry_balanced AFTER INSERT ON finance_entries DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION scholar_finance_balanced();
CREATE FUNCTION scholar_finance_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'posted ledger is immutable' USING ERRCODE='23514'; END $$;
CREATE TRIGGER finance_journal_immutable BEFORE UPDATE OR DELETE ON finance_journals FOR EACH ROW EXECUTE FUNCTION scholar_finance_immutable();
CREATE TRIGGER finance_entry_immutable BEFORE UPDATE OR DELETE ON finance_entries FOR EACH ROW EXECUTE FUNCTION scholar_finance_immutable();

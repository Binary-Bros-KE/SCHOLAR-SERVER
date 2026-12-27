-- Every movement of money, in one ledger-style list for Finance → Transactions.
-- Money in: fees, events, ...  Money out: expenses, refunds, ...  More categories are added over time.
-- Rows are never deleted: a mistaken transaction is cancelled, with who, when and why.
CREATE TABLE transactions (
  school_id UUID NOT NULL REFERENCES schools(id),
  id UUID NOT NULL,
  number TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  category TEXT NOT NULL,
  amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
  occurred_on DATE NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  party TEXT NOT NULL DEFAULT '',
  student_id UUID,
  payment_method_id UUID,
  payment_method TEXT NOT NULL DEFAULT '',
  reference TEXT NOT NULL DEFAULT '',
  -- Where it came from: 'manual', 'admission', 'finance-payment', ...
  source TEXT NOT NULL,
  source_id UUID,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','cancelled')),
  cancelled_at TIMESTAMPTZ,
  cancelled_by UUID REFERENCES users(id),
  cancel_reason TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, id),
  UNIQUE (school_id, number)
);
CREATE INDEX transactions_recent ON transactions(school_id, occurred_on DESC, created_at DESC);
CREATE UNIQUE INDEX transactions_source ON transactions(school_id, source, source_id) WHERE source_id IS NOT NULL;
CREATE TABLE transaction_heads (
  school_id UUID PRIMARY KEY REFERENCES schools(id),
  next_number BIGINT NOT NULL DEFAULT 1
);
CREATE TABLE transaction_commands (
  school_id UUID NOT NULL REFERENCES schools(id),
  operation_id UUID NOT NULL,
  actor_id UUID NOT NULL REFERENCES users(id),
  request_hash TEXT NOT NULL,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, operation_id)
);

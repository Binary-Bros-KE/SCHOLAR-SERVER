-- How an institution accepts money: M-PESA, cash, a bank paybill and so on. Fee collection
-- lists the active methods and asks for a payment reference only when the method needs one.
-- Code/secondary code hold details such as a paybill and account number, with their own labels.
CREATE TABLE payment_methods (
  school_id UUID NOT NULL REFERENCES schools(id),
  id UUID NOT NULL,
  name TEXT NOT NULL,
  reference_required BOOLEAN NOT NULL DEFAULT true,
  code_label TEXT NOT NULL DEFAULT '',
  code TEXT NOT NULL DEFAULT '',
  secondary_label TEXT NOT NULL DEFAULT '',
  secondary_code TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_by UUID REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, id)
);
CREATE UNIQUE INDEX payment_method_name ON payment_methods(school_id, lower(name));
-- The built-in methods are added once per institution; deleting them later does not bring them back.
CREATE TABLE payment_method_seeds (
  school_id UUID PRIMARY KEY REFERENCES schools(id),
  seeded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE payment_method_commands (
  school_id UUID NOT NULL REFERENCES schools(id),
  operation_id UUID NOT NULL,
  actor_id UUID NOT NULL REFERENCES users(id),
  request_hash TEXT NOT NULL,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, operation_id)
);

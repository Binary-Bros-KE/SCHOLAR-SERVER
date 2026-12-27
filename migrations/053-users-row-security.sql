-- Accounts are rows of an institution like everything else: a tenant query only sees the accounts
-- of its own institution (plus operators, who belong to none) and can only write its own.
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON users TO scholar_tenant
  USING (school_id = scholar_current_school() OR school_id IS NULL)
  WITH CHECK (school_id = scholar_current_school());

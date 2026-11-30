-- Database backstop for tenant isolation. withSchool switches each tenant transaction to
-- scholar_tenant with app.school_id set; RLS then hides every other institution's rows even
-- when a query forgets its school_id predicate. The owning login role (migrations, sign-in,
-- platform operators) is not subject to these policies.
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='scholar_tenant') THEN CREATE ROLE scholar_tenant NOLOGIN; END IF;
END;
$$;
GRANT scholar_tenant TO CURRENT_USER;
GRANT USAGE ON SCHEMA public TO scholar_tenant;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO scholar_tenant;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO scholar_tenant;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT,INSERT,UPDATE,DELETE ON TABLES TO scholar_tenant;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE,SELECT ON SEQUENCES TO scholar_tenant;
CREATE FUNCTION scholar_current_school() RETURNS uuid LANGUAGE sql STABLE AS $$
 SELECT NULLIF(current_setting('app.school_id', true), '')::uuid
$$;
-- memberships is the cross-institution identity link (shared-identity safety checks count it);
-- account_outbox holds encrypted platform deliveries whose school_id may be NULL.
DO $$
DECLARE t TEXT;
BEGIN
 FOR t IN SELECT c.table_name FROM information_schema.columns c JOIN information_schema.tables x
   ON x.table_schema=c.table_schema AND x.table_name=c.table_name AND x.table_type='BASE TABLE'
   WHERE c.table_schema='public' AND c.column_name='school_id' AND c.table_name NOT IN ('memberships','account_outbox')
 LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY tenant_isolation ON %I TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school())', t);
 END LOOP;
END;
$$;
ALTER TABLE schools ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON schools TO scholar_tenant USING (id=scholar_current_school()) WITH CHECK (id=scholar_current_school());

-- Payment methods and transactions (039–042) were added without the tenant backstop from 026.
-- Enable it on every institution table still missing it, the same way 026 does.
DO $$
DECLARE t TEXT;
BEGIN
 FOR t IN SELECT c.table_name FROM information_schema.columns c
   JOIN information_schema.tables x ON x.table_schema=c.table_schema AND x.table_name=c.table_name AND x.table_type='BASE TABLE'
   JOIN pg_class k ON k.relname=c.table_name AND k.relnamespace='public'::regnamespace
   WHERE c.table_schema='public' AND c.column_name='school_id' AND NOT k.relrowsecurity
     AND c.table_name NOT IN ('memberships','account_outbox')
 LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY tenant_isolation ON %I TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school())', t);
 END LOOP;
END;
$$;

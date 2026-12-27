-- Permanent platform identifiers, separate from historical invoice redemption tokens.
CREATE TABLE tenant_licences (
 school_id UUID PRIMARY KEY REFERENCES schools(id),
 licence_key TEXT NOT NULL UNIQUE DEFAULT (
  replace(gen_random_uuid()::text,'-','') || replace(gen_random_uuid()::text,'-','')
 ) CHECK(licence_key ~ '^[a-z0-9]{64}$'),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
REVOKE ALL ON tenant_licences FROM scholar_tenant;
INSERT INTO tenant_licences(school_id) SELECT id FROM schools;
CREATE FUNCTION scholar_create_tenant_licence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO tenant_licences(school_id) VALUES(NEW.id);
 RETURN NEW;
END;
$$;
CREATE TRIGGER create_tenant_licence AFTER INSERT ON schools
 FOR EACH ROW EXECUTE FUNCTION scholar_create_tenant_licence();
CREATE FUNCTION scholar_immutable_tenant_licence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Tenant licence identifiers are immutable';
END;
$$;
CREATE TRIGGER immutable_tenant_licence BEFORE UPDATE OR DELETE OR TRUNCATE ON tenant_licences
 FOR EACH STATEMENT EXECUTE FUNCTION scholar_immutable_tenant_licence();

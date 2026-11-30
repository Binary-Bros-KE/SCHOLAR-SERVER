ALTER TABLE schools ADD COLUMN slug TEXT;
ALTER TABLE schools ADD COLUMN contact_email TEXT;
ALTER TABLE schools ADD COLUMN contact_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE schools ADD COLUMN owner_name TEXT NOT NULL DEFAULT '';
ALTER TABLE schools ADD COLUMN country TEXT NOT NULL DEFAULT 'Kenya';
ALTER TABLE schools ADD COLUMN timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi';
ALTER TABLE schools ADD COLUMN currency TEXT NOT NULL DEFAULT 'KES';
ALTER TABLE schools ADD COLUMN notes TEXT NOT NULL DEFAULT '';
ALTER TABLE schools ADD COLUMN profile_version INTEGER NOT NULL DEFAULT 1;
UPDATE schools SET slug='tenant-'||replace(id::text,'-','');
UPDATE schools s SET contact_email=u.email,owner_name=u.name FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.school_id=s.id AND m.role='owner';
ALTER TABLE schools ALTER COLUMN slug SET NOT NULL;
ALTER TABLE schools ADD CONSTRAINT schools_slug_unique UNIQUE(slug);
ALTER TABLE schools ADD CONSTRAINT schools_slug_format CHECK(slug ~ '^[a-z][a-z0-9-]{1,61}[a-z0-9]$');
CREATE FUNCTION scholar_tenant_slug() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='INSERT' AND NEW.slug IS NULL THEN NEW.slug='tenant-'||replace(NEW.id::text,'-',''); END IF;
 IF TG_OP='UPDATE' AND NEW.slug IS DISTINCT FROM OLD.slug THEN RAISE EXCEPTION 'Tenant URL cannot be changed'; END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER tenant_slug BEFORE INSERT OR UPDATE ON schools FOR EACH ROW EXECUTE FUNCTION scholar_tenant_slug();
CREATE TABLE tenant_commands (
 operation_id UUID PRIMARY KEY, actor_id UUID NOT NULL REFERENCES users(id), request_hash TEXT NOT NULL, response JSONB NOT NULL
);

-- One sign-in page photo per institution (System > Appearance). Removing it keeps the row with no
-- bytes so the version keeps rising: browsers cache the image by version, and a reused version
-- would show a stale photo.
CREATE TABLE sign_in_images (
 school_id UUID PRIMARY KEY REFERENCES schools(id),
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 content_type TEXT CHECK(content_type IN ('image/jpeg','image/png','image/webp')),
 data BYTEA CHECK(octet_length(data)<=2621440),
 updated_by UUID NOT NULL REFERENCES users(id),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 CHECK((data IS NULL)=(content_type IS NULL))
);
ALTER TABLE sign_in_images ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sign_in_images TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

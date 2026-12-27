-- One cover image per course. The bytes live in the file bucket when one is configured
-- (storage_key), otherwise in data. Removing a cover keeps the row with neither, so the version
-- keeps rising: browsers cache the image by version, and a reused version would show a stale cover.
CREATE TABLE course_images (
 school_id UUID NOT NULL,
 course_id UUID NOT NULL,
 version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 content_type TEXT CHECK(content_type IN ('image/jpeg','image/png','image/webp')),
 size_bytes INTEGER CHECK(size_bytes>0 AND size_bytes<=2621440),
 data BYTEA CHECK(octet_length(data)<=2621440),
 storage_key TEXT,
 updated_by UUID NOT NULL REFERENCES users(id),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,course_id),
 FOREIGN KEY(school_id,course_id) REFERENCES courses(school_id,id),
 CHECK(data IS NULL OR storage_key IS NULL),
 CHECK((content_type IS NULL)=(data IS NULL AND storage_key IS NULL)),
 CHECK((content_type IS NULL)=(size_bytes IS NULL))
);
ALTER TABLE course_images ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON course_images TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

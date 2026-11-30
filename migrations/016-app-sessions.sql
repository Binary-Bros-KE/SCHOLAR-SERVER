ALTER TABLE browser_sessions ADD COLUMN audience TEXT NOT NULL DEFAULT 'tenant' CHECK(audience IN ('tenant','platform'));

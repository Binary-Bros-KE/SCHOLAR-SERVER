-- The institution's own profile (System -> Institution), separate from the platform operator's
-- tenant record. Its abbreviation drives generated admission numbers: [ABBR]-[MON]-[COUNT].
CREATE TABLE institution_profiles (
 school_id UUID PRIMARY KEY REFERENCES schools(id), version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 payload JSONB NOT NULL, updated_by UUID NOT NULL REFERENCES users(id), updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE institution_profile_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, PRIMARY KEY(school_id,operation_id)
);
-- Running admission count per institution; it never resets.
CREATE TABLE admission_number_heads (
 school_id UUID PRIMARY KEY REFERENCES schools(id), next_number INTEGER NOT NULL DEFAULT 1 CHECK(next_number>0)
);
ALTER TABLE institution_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE institution_profile_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE admission_number_heads ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON institution_profiles TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON institution_profile_commands TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());
CREATE POLICY tenant_isolation ON admission_number_heads TO scholar_tenant USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

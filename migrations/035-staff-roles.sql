-- Named staff roles per institution. A role's access level decides what the server permits;
-- its tabs decide what the sidebar shows. tabs NULL means every tab the access level allows.
-- Built-in roles (key set) are created on first use and cannot be deleted; custom roles can.
CREATE TABLE staff_roles (
 school_id UUID NOT NULL REFERENCES schools(id), id UUID NOT NULL,
 key TEXT CHECK (key IN ('super_admin','registrar','accountant','reception','academic_admin','auditor','tutor')),
 name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
 access TEXT NOT NULL CHECK (access IN ('super_admin','registrar','accountant','reception','academic_admin','auditor','tutor')),
 tabs TEXT[], version INTEGER NOT NULL DEFAULT 1 CHECK (version>0),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY (school_id,id), CHECK (key IS NULL OR key=access)
);
CREATE UNIQUE INDEX staff_role_name ON staff_roles(school_id,lower(name));
CREATE UNIQUE INDEX staff_role_key ON staff_roles(school_id,key) WHERE key IS NOT NULL;
ALTER TABLE workspace_assignments ADD COLUMN staff_role_id UUID;
ALTER TABLE workspace_assignments ADD CONSTRAINT workspace_assignment_staff_role
 FOREIGN KEY (school_id,staff_role_id) REFERENCES staff_roles(school_id,id);
ALTER TABLE staff_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON staff_roles TO scholar_tenant
 USING (school_id=scholar_current_school()) WITH CHECK (school_id=scholar_current_school());

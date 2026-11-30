CREATE TABLE employee_departments (
 id UUID PRIMARY KEY, school_id UUID NOT NULL REFERENCES schools(id), name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
 active BOOLEAN NOT NULL DEFAULT true, UNIQUE(school_id,id)
);
CREATE UNIQUE INDEX employee_department_name ON employee_departments(school_id,lower(name));
CREATE TABLE employees (
 id UUID PRIMARY KEY, school_id UUID NOT NULL REFERENCES schools(id), employee_number TEXT NOT NULL,
 first_name TEXT NOT NULL, last_name TEXT NOT NULL, email TEXT, phone TEXT,
 department_id UUID, position TEXT, status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','active','suspended','ended')),
 start_date DATE, end_date DATE, version INTEGER NOT NULL DEFAULT 1 CHECK(version>0),
 user_id UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 UNIQUE(school_id,id), UNIQUE(school_id,user_id),
 FOREIGN KEY(school_id,department_id) REFERENCES employee_departments(school_id,id),
 FOREIGN KEY(school_id,user_id) REFERENCES memberships(school_id,user_id),
 CHECK(end_date IS NULL OR (start_date IS NOT NULL AND end_date>=start_date)),
 CHECK(status='draft' OR (department_id IS NOT NULL AND position IS NOT NULL AND start_date IS NOT NULL)),
 CHECK(status<>'ended' OR end_date IS NOT NULL)
);
CREATE UNIQUE INDEX employee_number_unique ON employees(school_id,lower(employee_number));
CREATE TABLE employee_events (
 sequence BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 school_id UUID NOT NULL, employee_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 event TEXT NOT NULL, reason TEXT NOT NULL, effective_on DATE NOT NULL, snapshot JSONB NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), FOREIGN KEY(school_id,employee_id) REFERENCES employees(school_id,id)
);
ALTER TABLE invitations ADD COLUMN employee_id UUID;
ALTER TABLE invitations ADD CONSTRAINT invitation_employee FOREIGN KEY(school_id,employee_id) REFERENCES employees(school_id,id);
CREATE TABLE people_commands (
 school_id UUID NOT NULL REFERENCES schools(id), operation_id UUID NOT NULL, actor_id UUID NOT NULL REFERENCES users(id),
 request_hash TEXT NOT NULL, response JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
 PRIMARY KEY(school_id,operation_id)
);
ALTER TABLE devices ADD COLUMN workspace TEXT CHECK(workspace IN ('admin','tutor','student'));
ALTER TABLE sessions ADD COLUMN id UUID NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE sessions ADD CONSTRAINT session_public_id UNIQUE(id);
CREATE TABLE school_sessions (
 school_id UUID NOT NULL REFERENCES schools(id), session_id UUID NOT NULL REFERENCES sessions(id),
 first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(), revoked_at TIMESTAMPTZ,
 PRIMARY KEY(school_id,session_id)
);

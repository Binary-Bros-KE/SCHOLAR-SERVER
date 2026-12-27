-- Employees are official (on the payroll) or casual (engaged as needed). Existing staff are official.
ALTER TABLE employees ADD COLUMN employment_type TEXT NOT NULL DEFAULT 'official'
 CHECK (employment_type IN ('official','casual'));

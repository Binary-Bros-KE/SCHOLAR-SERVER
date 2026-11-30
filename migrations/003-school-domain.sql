ALTER TABLE sync_records DROP CONSTRAINT sync_records_entity_type_check;
ALTER TABLE sync_records ADD CONSTRAINT sync_records_entity_type_check
  CHECK(entity_type IN ('school','note','academicYear','term','class','student','guardian','studentGuardian','enrollment'));
CREATE UNIQUE INDEX student_admission_unique ON sync_records(school_id, (payload->>'admissionNumber'))
  WHERE entity_type = 'student' AND deleted = false;
CREATE UNIQUE INDEX enrollment_active_unique ON sync_records(school_id, (payload->>'studentId'), (payload->>'academicYearId'))
  WHERE entity_type = 'enrollment' AND deleted = false AND payload->>'status' = 'active';
CREATE INDEX domain_parent_year ON sync_records(school_id, entity_type, (payload->>'academicYearId'));
CREATE INDEX domain_enrollment_class ON sync_records(school_id, (payload->>'classId')) WHERE entity_type = 'enrollment';

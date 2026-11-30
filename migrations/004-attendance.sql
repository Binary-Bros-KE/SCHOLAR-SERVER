ALTER TABLE sync_records DROP CONSTRAINT sync_records_entity_type_check;
ALTER TABLE sync_records ADD CONSTRAINT sync_records_entity_type_check
 CHECK(entity_type IN ('school','note','academicYear','term','class','student','guardian','studentGuardian','enrollment','attendanceSettings','attendance'));
CREATE UNIQUE INDEX attendance_student_day_unique ON sync_records(school_id,(payload->>'studentId'),(payload->>'date')) WHERE entity_type='attendance' AND deleted=false;
CREATE UNIQUE INDEX attendance_settings_unique ON sync_records(school_id) WHERE entity_type='attendanceSettings' AND deleted=false;
CREATE INDEX attendance_register ON sync_records(school_id,(payload->>'classId'),(payload->>'date')) WHERE entity_type='attendance';
CREATE INDEX attendance_enrollment ON sync_records(school_id,(payload->>'enrollmentId')) WHERE entity_type='attendance';

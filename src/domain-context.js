// Fixed, parameterized predicates load the records needed by shared business rules.
export async function loadDomainContext(
  client,
  schoolId,
  type,
  entityId,
  payload,
) {
  const filters = {
    academicYear: [
      "entity_type = 'academicYear' OR (entity_type IN ('term','enrollment','attendance') AND payload->>'academicYearId' = $2)",
      [entityId],
    ],
    term: [
      "(entity_type = 'academicYear' AND entity_id::text = $2) OR (entity_type = 'term' AND payload->>'academicYearId' = $2)",
      [payload.academicYearId],
    ],
    class: [
      "(entity_type = 'academicYear' AND entity_id::text = $2) OR (entity_type = 'class' AND payload->>'academicYearId' = $2) OR (entity_type = 'enrollment' AND payload->>'classId' = $3)",
      [payload.academicYearId, entityId],
    ],
    student: [
      "(entity_type = 'student' AND payload->>'admissionNumber' = $2) OR (entity_type = 'enrollment' AND payload->>'studentId' = $3)",
      [payload.admissionNumber, entityId],
    ],
    guardian: [
      "entity_type = 'studentGuardian' AND payload->>'guardianId' = $2",
      [entityId],
    ],
    studentGuardian: [
      "(entity_type = 'student' AND entity_id::text = $2) OR (entity_type = 'guardian' AND entity_id::text = $3) OR (entity_type = 'studentGuardian' AND payload->>'studentId' = $2 AND payload->>'guardianId' = $3)",
      [payload.studentId, payload.guardianId],
    ],
    enrollment: [
      "(entity_type = 'student' AND entity_id::text = $2) OR (entity_type = 'class' AND payload->>'academicYearId' = $4) OR (entity_type = 'academicYear' AND entity_id::text = $4) OR (entity_type = 'enrollment' AND (payload->>'classId' = $3 OR payload->>'studentId' = $2)) OR (entity_type = 'attendance' AND payload->>'enrollmentId' = $5)",
      [payload.studentId, payload.classId, payload.academicYearId, entityId],
    ],
    attendanceSettings: [
      "entity_type IN ('attendanceSettings','attendance')",
      [],
    ],
    attendance: [
      "(entity_type='student' AND entity_id::text=$2) OR (entity_type='enrollment' AND entity_id::text=$3) OR (entity_type='academicYear' AND entity_id::text=$4) OR (entity_type='class' AND entity_id::text=$5) OR (entity_type='attendanceSettings' AND entity_id::text=$6) OR (entity_type='attendance' AND payload->>'studentId'=$2 AND payload->>'date'=$7)",
      [
        payload.studentId,
        payload.enrollmentId,
        payload.academicYearId,
        payload.classId,
        payload.settingsId,
        payload.date,
      ],
    ],
  };
  const [predicate, params] = filters[type];
  return (
    await client.query(
      `SELECT entity_type AS "entityType", entity_id AS "entityId", payload FROM sync_records
    WHERE school_id = $1 AND deleted = false AND (${predicate})`,
      [schoolId, ...params],
    )
  ).rows;
}

// Versioned policy for the foundation entities. Later modules add explicit actions.
export const ACCESS_POLICY_VERSION = 1;
export const WORKSPACES = ["admin", "tutor", "student"];
export const ADMIN_ROLES = [
  "super_admin",
  "registrar",
  "accountant",
  "reception",
  "academic_admin",
  "auditor",
];
export function workspaceRole(workspace, role) {
  return workspace === "admin"
    ? ADMIN_ROLES.includes(role)
    : ["tutor", "student"].includes(workspace) && role === workspace;
}
export function workspaceActions(role) {
  const read = ["workspace.read"];
  if (role === "super_admin")
    return [
      ...read,
      "access.manage",
      "operations.read",
      "admissions.manage",
      "students.read",
      "students.update",
      "registration.manage",
      "finance.read",
      "finance.post",
      "finance.approve",
      "academics.read",
      "academics.update",
      "attendance.read",
      "attendance.mark",
      "teaching.read",
      "teaching.manage",
    ];
  if (role === "registrar")
    return [
      ...read,
      "students.read",
      "academics.read",
      "admissions.manage",
      "registration.manage",
    ];
  if (role === "academic_admin")
    return [
      ...read,
      "academics.read",
      "attendance.read",
      "teaching.read",
      "teaching.manage",
    ];
  if (role === "tutor")
    return [
      ...read,
      "students.read",
      "academics.read",
      "attendance.read",
      "teaching.read",
    ];
  if (role === "student")
    return [
      ...read,
      "students.self.read",
      "academics.read",
      "attendance.self.read",
      "teaching.read",
    ];
  // Finance, employee and audit projections are added with those modules.
  if (role === "accountant") return [...read, "finance.read", "finance.post"];
  if (role === "auditor") return [...read, "finance.read", "operations.read"];
  if (role === "reception") return read;
  return [];
}

/** Project before serialization. Never ship hidden personal fields to a client. */
export function projectWorkspace(records, assignment) {
  const { workspace, role, scopeIds } = assignment;
  if (!workspaceRole(workspace, role) || !Array.isArray(scopeIds))
    throw new Error("INVALID_WORKSPACE_ASSIGNMENT");
  const live = records.filter((r) => !r.deleted);
  if (workspace === "admin" && role === "super_admin")
    return live.filter((r) => r.entityType !== "note");
  // Only explicit student links and legacy class assignments are supported here.
  // Department/program/offering scopes are introduced with their domain entities.
  const students = new Set(
    workspace === "student" || role === "registrar" ? scopeIds : [],
  );
  const classes = new Set(
    workspace === "tutor" || role === "academic_admin" ? scopeIds : [],
  );
  if (workspace === "tutor") {
    for (const r of live)
      if (
        r.entityType === "enrollment" &&
        r.payload.status === "active" &&
        classes.has(r.payload.classId)
      )
        students.add(r.payload.studentId);
  }
  if (workspace === "student" || role === "registrar") {
    for (const r of live)
      if (r.entityType === "enrollment" && students.has(r.payload.studentId))
        classes.add(r.payload.classId);
  }
  const years = new Set(
    live
      .filter((r) => r.entityType === "class" && classes.has(r.entityId))
      .map((r) => r.payload.academicYearId),
  );
  const result = [];
  for (const record of live) {
    const { entityType: type, entityId: id, payload: p } = record;
    if (type === "school") {
      result.push({ ...record, payload: { name: p.name } });
      continue;
    }
    if (type === "student" && students.has(id)) {
      const payload = {
        admissionNumber: p.admissionNumber,
        firstName: p.firstName,
        lastName: p.lastName,
        active: p.active,
      };
      if (workspace === "student") payload.birthDate = p.birthDate;
      result.push({ ...record, payload });
    } else if (
      type === "enrollment" &&
      students.has(p.studentId) &&
      classes.has(p.classId)
    ) {
      if (workspace === "tutor")
        result.push({
          ...record,
          payload: {
            studentId: p.studentId,
            classId: p.classId,
            academicYearId: p.academicYearId,
            status: p.status,
          },
        });
      else result.push(record);
    } else if (type === "class" && classes.has(id)) result.push(record);
    else if (
      ["academicYear", "term"].includes(type) &&
      years.has(type === "academicYear" ? id : p.academicYearId)
    )
      result.push(record);
    else if (
      type === "attendance" &&
      !p.voided &&
      (workspace === "student"
        ? students.has(p.studentId)
        : workspace === "tutor"
          ? students.has(p.studentId) && classes.has(p.classId)
          : role === "academic_admin" && classes.has(p.classId))
    ) {
      const { note: _note, ...payload } = p;
      result.push({ ...record, payload });
    }
  }
  return result;
}

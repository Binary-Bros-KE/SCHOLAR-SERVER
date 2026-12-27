import { fail } from "./errors.js";

// A person has one dashboard per institution: admin, tutor or student. Changing a role within the
// same workspace is fine; adding a second kind of workspace is refused.
export async function requireSingleWorkspace(c, schoolId, userId, workspace) {
  const other = (
    await c.query(
      "SELECT workspace FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace<>$3 LIMIT 1",
      [schoolId, userId, workspace],
    )
  ).rows[0];
  if (other) fail(409, other.workspace === "student" ? "LOGIN_IS_STUDENT" : "LOGIN_IS_STAFF");
}

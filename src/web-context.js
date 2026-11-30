import { fail } from "./errors.js";
import { hashToken } from "./security.js";
export const WEB_CONTEXT = Symbol("server-verified browser context");
export const webContext = (workspace, legacy) => ({
  [WEB_CONTEXT]: true,
  workspace,
  legacy,
});
export async function authorizeWebAdmin(
  c,
  token,
  schoolId,
  userId,
  m,
  context,
) {
  return authorizeWebRoles(c, token, schoolId, userId, m, context, [
    "super_admin",
  ]);
}
export async function authorizeWebRoles(
  c,
  token,
  schoolId,
  userId,
  m,
  context,
  roles,
) {
  if (!context?.[WEB_CONTEXT] || context.workspace !== "admin")
    fail(403, "ADMIN_CONTEXT_REQUIRED");
  if (
    !(
      await c.query("SELECT 1 FROM browser_sessions WHERE token_hash=$1", [
        hashToken(token),
      ])
    ).rowCount
  )
    fail(401, "UNAUTHORIZED");
  if (context.legacy) {
    if (m.role !== "owner" || !m.legacy_access) fail(403, "FORBIDDEN");
    return "super_admin";
  }
  const assignment = (
    await c.query(
      "SELECT role FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='admin' AND role=ANY($3::text[])",
      [schoolId, userId, roles],
    )
  ).rows;
  if (!assignment.length) fail(403, "FORBIDDEN");
  return assignment.some((x) => x.role === "super_admin")
    ? "super_admin"
    : assignment[0].role;
}

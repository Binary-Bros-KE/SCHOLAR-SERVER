import { randomBytes, randomUUID } from "node:crypto";
import { transaction } from "../src/database.js";
import { hashPassword, verifyPassword } from "../src/security.js";
import { requireSingleWorkspace } from "../src/single-workspace.js";
import { fail } from "../src/errors.js";

// Test setup only. Scholar has no invitations: accounts are created ready to use. Many fixtures
// still describe a member in two steps (who, then name/password), so `invite`/`inviteWorkspace`
// record the member here in memory and `acceptInvitation` writes the user, membership and
// workspace grant directly, with the same rows and checks a real account creation makes.
const byPool = new WeakMap();
// One staging area per database, so separate helpers in a test file share it.
export function members(pool) {
  if (!byPool.has(pool)) byPool.set(pool, fixtureMembers(pool));
  return byPool.get(pool);
}
function fixtureMembers(pool) {
  const staged = new Map();
  function stage(schoolId, input) {
    const invitationToken = randomBytes(32).toString("base64url");
    staged.set(invitationToken, { schoolId, ...input });
    return { id: randomUUID(), invitationToken };
  }
  return {
    invite: async (_token, schoolId, { email, role }) =>
      stage(schoolId, { email, role, assignment: null }),
    inviteWorkspace: async (_token, schoolId, { email, assignment }) =>
      stage(schoolId, { email, role: "staff", assignment }),
    async acceptInvitation({ invitationToken, name, password }) {
      const m = staged.get(invitationToken);
      if (!m) fail(409, "MEMBER_FIXTURE_UNKNOWN");
      return transaction(pool, async (c) => {
        const tenant = (
          await c.query(
            "SELECT COALESCE(to_jsonb(s)->>'status','active') AS status FROM schools s WHERE id=$1",
            [m.schoolId],
          )
        ).rows[0];
        if (!tenant || tenant.status !== "active") fail(423, "TENANT_SUSPENDED");
        let user = (
          await c.query("SELECT id,password_hash FROM users WHERE email=$1 AND school_id=$2 FOR UPDATE", [m.email, m.schoolId])
        ).rows[0];
        if (user) {
          if (!(await verifyPassword(password, user.password_hash)))
            fail(401, "INVALID_CREDENTIALS");
        } else {
          user = { id: randomUUID() };
          await c.query(
            "INSERT INTO users(id,email,name,password_hash,school_id) VALUES($1,$2,$3,$4,$5)",
            [user.id, m.email, name, await hashPassword(password), m.schoolId],
          );
        }
        if (
          (await c.query("SELECT 1 FROM memberships WHERE school_id=$1 AND user_id=$2", [m.schoolId, user.id]))
            .rowCount
        )
          fail(409, "MEMBERSHIP_EXISTS");
        await c.query(
          "INSERT INTO memberships(school_id,user_id,role,legacy_access) VALUES($1,$2,$3,$4)",
          [m.schoolId, user.id, m.role, !m.assignment],
        );
        if (m.assignment) {
          const a = m.assignment;
          await requireSingleWorkspace(c, m.schoolId, user.id, a.workspace);
          await c.query(
            "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids) VALUES($1,$2,$3,$4,$5)",
            [m.schoolId, user.id, a.workspace, a.role, a.scopeIds],
          );
        }
        staged.delete(invitationToken);
        return { userId: user.id, schoolId: m.schoolId, role: m.role };
      });
    },
  };
}

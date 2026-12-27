import { transaction } from "./database.js";
import { hashToken, issueToken } from "./security.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { projectWorkspace, workspaceActions } from "./domain/access.js";
import { admissionDay } from "./domain/admissions.js";
import { authorizeWebAdmin } from "./web-context.js";
import { appearanceRecord } from "./domain/appearance.js";
export function createWebService(pool, { session, withSchool, deliver }) {
  return {
    async webAccess(token, schoolId, input) {
      v.fields(input, ["workspace", "legacy"]);
      if (
        typeof input.legacy !== "boolean" ||
        !["admin", "tutor", "student"].includes(input.workspace)
      )
        fail(400, "INVALID_WORKSPACE");
      return withSchool(
        token,
        schoolId,
        false,
        async (c, user, m) => {
          if (
            !(
              await c.query(
                "SELECT 1 FROM browser_sessions WHERE token_hash=$1 AND audience='tenant'",
                [hashToken(token)],
              )
            ).rowCount
          )
            fail(401, "UNAUTHORIZED");
          if (input.legacy) {
            if (
              input.workspace !== "admin" ||
              m.role !== "owner" ||
              !m.legacy_access
            )
              fail(403, "WORKSPACE_FORBIDDEN");
          } else if (
            !(
              await c.query(
                "SELECT 1 FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace=$3",
                [schoolId, user.user_id, input.workspace],
              )
            ).rowCount
          )
            fail(403, "WORKSPACE_FORBIDDEN");
          return { allowed: true, checkedAt: new Date().toISOString() };
        },
        true,
      );
    },
    async webIssueRecovery(token, schoolId, context, input) {
      v.fields(input, ["email", "reason"]);
      const email = v.email(input.email),
        reason = v.text(input.reason, 500);
      return withSchool(
        token,
        schoolId,
        false,
        async (c, user, m) => {
          await authorizeWebAdmin(c, token, schoolId, user.user_id, m, context);
          const target = (
            await c.query(
              "SELECT u.id FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.school_id=$1 AND m.active AND u.email=$2",
              [schoolId, email],
            )
          ).rows[0];
          if (!target) fail(404, "NOT_FOUND");
          // Inactive memberships count too: a later reactivation must not inherit a reset made here.
          const memberships = Number(
            (
              await c.query(
                "SELECT count(*) FROM memberships WHERE user_id=$1",
                [target.id],
              )
            ).rows[0].count,
          );
          if (target.id !== user.user_id && memberships !== 1)
            fail(403, "SHARED_IDENTITY_RECOVERY_REQUIRES_OPERATOR");
          const recoveryToken = issueToken();
          await c.query(
            "UPDATE password_recovery SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL",
            [target.id],
          );
          await c.query(
            "INSERT INTO password_recovery(token_hash,user_id) VALUES($1,$2)",
            [hashToken(recoveryToken), target.id],
          );
          await deliver(c, {
            recipient: email,
            kind: "password-recovery",
            token: recoveryToken,
            schoolId,
            expiresAt: new Date(Date.now() + 30 * 60000),
          });
          await c.query(
            "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,'access.recovery-issued',$3,$4)",
            [schoolId, user.user_id, target.id, { reason }],
          );
          // The token goes only to the account holder; administrators never learn it.
          return { delivery: "queued", expiresInMinutes: 30 };
        },
        true,
      );
    },
    async webRecords(token, schoolId, input) {
      v.fields(input, ["workspace", "legacy", "type", "after", "search"]);
      if (
        !["student", "class"].includes(input.type) ||
        !["admin", "tutor", "student"].includes(input.workspace) ||
        typeof input.legacy !== "boolean"
      )
        fail(400, "INVALID_INPUT");
      if (input.after) v.uuid(input.after);
      const search =
        typeof input.search === "string"
          ? input.search.trim().slice(0, 100)
          : "";
      return withSchool(
        token,
        schoolId,
        false,
        async (c, user, m) => {
          if (
            !(
              await c.query(
                "SELECT 1 FROM browser_sessions WHERE token_hash=$1",
                [hashToken(token)],
              )
            ).rowCount
          )
            fail(401, "UNAUTHORIZED");
          let role,
            scopes = [];
          if (input.legacy) {
            if (
              m.role !== "owner" ||
              !m.legacy_access ||
              input.workspace !== "admin"
            )
              fail(403, "FORBIDDEN");
            role = "super_admin";
          } else {
            const a = (
              await c.query(
                "SELECT role,scope_ids FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace=$3",
                [schoolId, user.user_id, input.workspace],
              )
            ).rows[0];
            if (!a) fail(403, "WORKSPACE_FORBIDDEN");
            role = a.role;
            scopes = a.scope_ids;
          }
          const rows = (
            await c.query(
              `SELECT r.entity_id AS id,r.payload FROM sync_records r WHERE r.school_id=$1 AND r.entity_type=$2 AND NOT r.deleted AND ($3::uuid IS NULL OR r.entity_id>$3) AND
          ($4='' OR concat_ws(' ',r.payload->>'firstName',r.payload->>'lastName',r.payload->>'admissionNumber',r.payload->>'name') ILIKE '%'||$4||'%') AND
          ($5='super_admin' OR ($2='student' AND (($5 IN ('student','registrar') AND r.entity_id=ANY($6::uuid[])) OR ($5='tutor' AND EXISTS(SELECT 1 FROM sync_records e WHERE e.school_id=$1 AND e.entity_type='enrollment' AND NOT e.deleted AND e.payload->>'studentId'=r.entity_id::text AND e.payload->>'status'='active' AND e.payload->>'classId'=ANY($7::text[]))))) OR
          ($2='class' AND (($5 IN ('tutor','academic_admin') AND r.entity_id=ANY($6::uuid[])) OR ($5 IN ('student','registrar') AND EXISTS(SELECT 1 FROM sync_records e WHERE e.school_id=$1 AND e.entity_type='enrollment' AND NOT e.deleted AND e.payload->>'classId'=r.entity_id::text AND e.payload->>'studentId'=ANY($7::text[])))))) ORDER BY r.entity_id LIMIT 26`,
              [
                schoolId,
                input.type,
                input.after || null,
                search,
                role,
                scopes,
                scopes,
              ],
            )
          ).rows;
          return {
            records: rows.slice(0, 25).map((r) =>
              input.type === "student"
                ? {
                    id: r.id,
                    firstName: r.payload.firstName,
                    lastName: r.payload.lastName,
                    admissionNumber: r.payload.admissionNumber,
                    active: r.payload.active,
                    ...(role === "student"
                      ? { birthDate: r.payload.birthDate ?? null }
                      : {}),
                  }
                : {
                    id: r.id,
                    name: r.payload.name,
                    active: r.payload.active,
                    capacity: r.payload.capacity ?? null,
                  },
            ),
            next: rows.length > 25 ? rows[24].id : null,
          };
        },
        true,
      );
    },
    async openBrowserSession(token, audience = "tenant") {
      if (!["tenant", "platform"].includes(audience))
        fail(400, "INVALID_INPUT");
      return transaction(pool, async (c) => {
        const user = await session(c, token);
        if (
          audience === "platform" &&
          !(
            await c.query(
              "SELECT 1 FROM platform_operators WHERE user_id=$1 AND active FOR SHARE",
              [user.user_id],
            )
          ).rowCount
        )
          fail(403, "PLATFORM_FORBIDDEN");
        const csrfToken = issueToken();
        await c.query(
          "INSERT INTO browser_sessions(token_hash,csrf_token,audience) VALUES($1,$2,$3)",
          [hashToken(token), csrfToken, audience],
        );
        return { csrfToken };
      });
    },
    async browserSession(token, audience = "tenant") {
      return transaction(pool, async (c) => {
        const user = await session(c, token);
        const browser = (
          await c.query(
            "SELECT csrf_token FROM browser_sessions WHERE token_hash=$1 AND audience=$2",
            [hashToken(token), audience],
          )
        ).rows[0];
        if (!browser) fail(401, "UNAUTHORIZED");
        return {
          csrfToken: browser.csrf_token,
          user: { id: user.user_id, name: user.name, email: user.email },
        };
      });
    },
    async webWorkspace(token, schoolId, input) {
      v.fields(input, ["workspace", "legacy"]);
      if (
        typeof input.legacy !== "boolean" ||
        !["admin", "tutor", "student"].includes(input.workspace)
      )
        fail(400, "INVALID_WORKSPACE");
      return withSchool(
        token,
        schoolId,
        false,
        async (c, user, m) => {
          if (
            !(
              await c.query(
                "SELECT 1 FROM browser_sessions WHERE token_hash=$1",
                [hashToken(token)],
              )
            ).rowCount
          )
            fail(401, "UNAUTHORIZED");
          let assignment;
          if (input.legacy) {
            if (
              input.workspace !== "admin" ||
              m.role !== "owner" ||
              !m.legacy_access
            )
              fail(403, "WORKSPACE_FORBIDDEN");
            assignment = {
              workspace: "admin",
              role: "super_admin",
              scopeIds: [],
              tabs: null,
            };
          } else {
            const row = (
              await c.query(
                // The named staff role (or the built-in one for its level) decides which tabs show.
                "SELECT a.role,a.scope_ids,r.name AS role_name,CASE WHEN r.key='super_admin' THEN NULL ELSE r.tabs END AS tabs FROM workspace_assignments a LEFT JOIN staff_roles r ON r.school_id=a.school_id AND (r.id=a.staff_role_id OR (a.staff_role_id IS NULL AND r.key=a.role)) WHERE a.school_id=$1 AND a.user_id=$2 AND a.workspace=$3 LIMIT 1",
                [schoolId, user.user_id, input.workspace],
              )
            ).rows[0];
            if (!row) fail(403, "WORKSPACE_FORBIDDEN");
            assignment = {
              workspace: input.workspace,
              role: row.role,
              scopeIds: row.scope_ids,
              tabs: row.tabs ?? null,
              roleName: row.role_name ?? null,
            };
          }
          const source = (
            await c.query(
              'SELECT entity_id AS "entityId",entity_type AS "entityType",version,payload,deleted FROM sync_records WHERE school_id=$1 ORDER BY entity_type,entity_id',
              [schoolId],
            )
          ).rows;
          const records = projectWorkspace(source, assignment),
            students = records.filter((r) => r.entityType === "student"),
            classes = records.filter((r) => r.entityType === "class"),
            attendance = records.filter(
              (r) =>
                r.entityType === "attendance" &&
                r.payload.date === admissionDay() &&
                !r.payload.voided,
            );
          const permitted = workspaceActions(assignment.role);
          const summary = {
            students: students.length,
            activeStudents: students.filter((r) => r.payload.active).length,
            classes: classes.length,
            attendanceToday: attendance.length,
          };
          const context = {
            schoolId,
            institution: m.name,
            workspace: assignment.workspace,
            role: assignment.role,
            actions: permitted,
            legacy: input.legacy,
            // Sidebar tabs this person may see; null means every tab their access level allows.
            // Tabs only hide pages: data shown elsewhere (the dashboard, say) is not filtered by them.
            tabs: assignment.tabs ?? null,
            roleName: assignment.roleName ?? null,
          };
          // Send bounded, purpose-specific online projections, never the institution's replication database.
          const studentRows = students.map((r) => ({
            id: r.entityId,
            admissionNumber: r.payload.admissionNumber,
            firstName: r.payload.firstName,
            lastName: r.payload.lastName,
            active: r.payload.active,
            ...(assignment.workspace === "student"
              ? { birthDate: r.payload.birthDate ?? null }
              : {}),
          }));
          return {
            context,
            summary,
            students: studentRows.slice(0, 100),
            studentsTruncated: studentRows.length > 100,
            classes: classes.slice(0, 100).map((r) => ({
              id: r.entityId,
              name: r.payload.name,
              capacity: r.payload.capacity ?? null,
              active: r.payload.active,
            })),
            asOf: new Date().toISOString(),
            schoolDay: admissionDay(),
            appearance: await appearanceRecord(c, schoolId),
          };
        },
        true,
      );
    },
  };
}

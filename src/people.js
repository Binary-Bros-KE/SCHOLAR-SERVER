import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { hashToken, issueToken } from "./security.js";
import { workspaceRole } from "./domain/access.js";
import { schoolDate } from "./domain/index.js";
import { WEB_CONTEXT, authorizeWebAdmin } from "./web-context.js";

const employeeSelect = `id, employee_number AS "employeeNumber", first_name AS "firstName", last_name AS "lastName", email, phone,
 department_id AS "departmentId", position, status, start_date::text AS "startDate", end_date::text AS "endDate", version, user_id AS "userId"`;
const normalize = (x) =>
  Array.isArray(x)
    ? x.map(normalize)
    : x && typeof x === "object"
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, normalize(x[k])]),
        )
      : x;
function date(x, optional = false) {
  if (optional && (x === null || x === "")) return null;
  if (
    typeof x !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(x) ||
    !Number.isFinite(Date.parse(x + "T00:00:00Z")) ||
    new Date(x + "T00:00:00Z").toISOString().slice(0, 10) !== x
  )
    fail(400, "INVALID_DATE");
  return x;
}
const optional = (x, max = 100) =>
  x === null || x === "" ? null : v.text(x, max);

export function createPeopleService(pool, { withSchool, deliver }) {
  async function authorize(c, schoolId, actor, membership, context) {
    if (membership.role === "owner" && membership.legacy_access) return;
    if (context?.workspace !== "admin") fail(403, "ADMIN_CONTEXT_REQUIRED");
    v.uuid(context.deviceId);
    v.token(context.deviceToken);
    if (
      !(
        await c.query(
          `SELECT 1 FROM workspace_assignments a JOIN devices d ON d.school_id=a.school_id AND d.user_id=a.user_id
   WHERE a.school_id=$1 AND a.user_id=$2 AND a.workspace='admin' AND a.role='super_admin' AND d.id=$3 AND d.token_hash=$4 AND d.workspace='admin' AND d.revoked_at IS NULL`,
          [schoolId, actor, context.deviceId, hashToken(context.deviceToken)],
        )
      ).rowCount
    )
      fail(403, "FORBIDDEN");
  }
  function within(token, schoolId, context, work) {
    return withSchool(
      token,
      schoolId,
      false,
      async (c, actor, membership) => {
        if (context?.[WEB_CONTEXT])
          await authorizeWebAdmin(
            c,
            token,
            schoolId,
            actor.user_id,
            membership,
            context,
          );
        else await authorize(c, schoolId, actor.user_id, membership, context);
        return work(c, actor.user_id);
      },
      true,
    );
  }
  async function audit(c, schoolId, actor, event, subject, details = {}) {
    await c.query(
      "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
      [schoolId, actor, event, subject, details],
    );
  }
  async function invalidate(c, schoolId, userId, revoke = false) {
    await c.query(
      "UPDATE memberships SET access_revision=access_revision+1 WHERE school_id=$1 AND user_id=$2",
      [schoolId, userId],
    );
    await c.query(
      "DELETE FROM workspace_snapshots WHERE school_id=$1 AND user_id=$2",
      [schoolId, userId],
    );
    if (revoke) {
      await c.query(
        "UPDATE devices SET revoked_at=COALESCE(revoked_at,now()) WHERE school_id=$1 AND user_id=$2",
        [schoolId, userId],
      );
      await c.query(
        "UPDATE invitations SET revoked_at=COALESCE(revoked_at,now()) WHERE school_id=$1 AND created_by=$2",
        [schoolId, userId],
      );
    }
  }
  async function employee(c, schoolId, id, version) {
    v.uuid(id);
    const row = (
      await c.query(
        `SELECT ${employeeSelect} FROM employees WHERE school_id=$1 AND id=$2 FOR UPDATE`,
        [schoolId, id],
      )
    ).rows[0];
    if (!row) fail(404, "NOT_FOUND");
    if (version !== undefined && row.version !== version)
      fail(409, "STALE_EMPLOYEE");
    return row;
  }
  async function assignment(c, schoolId, input) {
    v.fields(input, ["workspace", "role", "scopeIds"]);
    if (
      !workspaceRole(input.workspace, input.role) ||
      input.workspace === "student" ||
      !Array.isArray(input.scopeIds) ||
      input.scopeIds.length > 500 ||
      new Set(input.scopeIds).size !== input.scopeIds.length
    )
      fail(400, "INVALID_ASSIGNMENT");
    for (const id of input.scopeIds) v.uuid(id);
    if (
      ["super_admin", "accountant", "reception", "auditor"].includes(
        input.role,
      ) &&
      input.scopeIds.length
    )
      fail(400, "INVALID_SCOPE");
    const type = input.role === "registrar" ? "student" : "class";
    if (
      input.scopeIds.length &&
      (
        await c.query(
          "SELECT 1 FROM sync_records WHERE school_id=$1 AND entity_type=$2 AND entity_id=ANY($3::uuid[]) AND NOT deleted",
          [schoolId, type, input.scopeIds],
        )
      ).rowCount !== input.scopeIds.length
    )
      fail(400, "INVALID_SCOPE");
  }
  async function protect(c, schoolId, actor, userId) {
    if (actor === userId) fail(409, "CANNOT_CHANGE_SELF");
    const target = (
      await c.query(
        "SELECT role,active FROM memberships WHERE school_id=$1 AND user_id=$2 FOR UPDATE",
        [schoolId, userId],
      )
    ).rows[0];
    if (!target) fail(404, "NOT_FOUND");
    if (target.role === "owner") fail(403, "OWNER_PROTECTED");
    return target;
  }
  return {
    async peopleDirectory(token, schoolId, context, query = {}) {
      return within(token, schoolId, context, async (c) => {
        const search =
          typeof query.search === "string"
            ? query.search.trim().slice(0, 100)
            : "";
        const after = query.after || null;
        if (after) v.uuid(after);
        const rows = (
          await c.query(
            `SELECT ${employeeSelect} FROM employees WHERE school_id=$1 AND ($2::uuid IS NULL OR id>$2) AND
     ($3='' OR employee_number ILIKE '%'||$3||'%' OR first_name ILIKE '%'||$3||'%' OR last_name ILIKE '%'||$3||'%') ORDER BY id LIMIT 101`,
            [schoolId, after, search],
          )
        ).rows;
        return {
          employees: rows.slice(0, 100),
          next: rows.length > 100 ? rows[99].id : null,
          departments: (
            await c.query(
              "SELECT id,name,active FROM employee_departments WHERE school_id=$1 ORDER BY lower(name)",
              [schoolId],
            )
          ).rows,
        };
      });
    },
    async peopleEmployee(token, schoolId, context, id) {
      return within(token, schoolId, context, async (c) => {
        const row = await employee(c, schoolId, id);
        const membership = row.userId
          ? (
              await c.query(
                'SELECT user_id AS "userId",active,legacy_access AS "legacyAccess",access_revision AS revision FROM memberships WHERE school_id=$1 AND user_id=$2',
                [schoolId, row.userId],
              )
            ).rows[0]
          : null;
        const accounts = row.userId
          ? (
              await c.query("SELECT id,email,name FROM users WHERE id=$1", [
                row.userId,
              ])
            ).rows[0]
          : null;
        return {
          employee: row,
          membership,
          account: accounts,
          assignments: row.userId
            ? (
                await c.query(
                  'SELECT workspace,role,scope_ids AS "scopeIds" FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 ORDER BY workspace',
                  [schoolId, row.userId],
                )
              ).rows
            : [],
          devices: row.userId
            ? (
                await c.query(
                  'SELECT id,name,workspace,created_at AS "createdAt",revoked_at AS "revokedAt" FROM devices WHERE school_id=$1 AND user_id=$2 ORDER BY created_at DESC LIMIT 100',
                  [schoolId, row.userId],
                )
              ).rows
            : [],
          sessions: row.userId
            ? (
                await c.query(
                  'SELECT s.id,s.expires_at AS "expiresAt",ss.first_seen_at AS "firstSeenAt",COALESCE(ss.revoked_at,s.revoked_at) AS "revokedAt" FROM school_sessions ss JOIN sessions s ON s.id=ss.session_id WHERE ss.school_id=$1 AND s.user_id=$2 ORDER BY ss.first_seen_at DESC LIMIT 100',
                  [schoolId, row.userId],
                )
              ).rows
            : [],
          invitations: (
            await c.query(
              'SELECT id,email,expires_at AS "expiresAt",accepted_at AS "acceptedAt",revoked_at AS "revokedAt",workspace_payload AS assignment FROM invitations WHERE school_id=$1 AND employee_id=$2 ORDER BY created_at DESC LIMIT 30',
              [schoolId, id],
            )
          ).rows,
          history: (
            await c.query(
              'SELECT sequence::text,event,reason,effective_on::text AS "effectiveOn",snapshot,created_at AS "createdAt" FROM employee_events WHERE school_id=$1 AND employee_id=$2 ORDER BY sequence DESC LIMIT 100',
              [schoolId, id],
            )
          ).rows,
          activity: (
            await c.query(
              'SELECT sequence::text,event,details,created_at AS "createdAt" FROM audit_events WHERE school_id=$1 AND entity_id=$2 ORDER BY sequence DESC LIMIT 100',
              [schoolId, id],
            )
          ).rows,
        };
      });
    },
    async peopleAccounts(token, schoolId, context, search = "") {
      return within(
        token,
        schoolId,
        context,
        async (c) =>
          (
            await c.query(
              `SELECT u.id,u.name,u.email,m.active FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.school_id=$1 AND ($2='' OR u.email ILIKE '%'||$2||'%' OR u.name ILIKE '%'||$2||'%') ORDER BY u.email LIMIT 50`,
              [
                schoolId,
                typeof search === "string" ? search.trim().slice(0, 100) : "",
              ],
            )
          ).rows,
      );
    },
    async peopleCommand(token, schoolId, context, request) {
      v.fields(request, ["operationId", "action", "subjectId", "input"]);
      v.uuid(request.operationId);
      v.uuid(request.subjectId);
      if (
        !request.input ||
        typeof request.input !== "object" ||
        Array.isArray(request.input)
      )
        fail(400, "INVALID_INPUT");
      const allowed = [
        "department.create",
        "employee.create",
        "employee.update",
        "employee.status",
        "employee.rehire",
        "account.link",
        "account.invite",
        "account.status",
        "assignment.set",
        "assignment.remove",
        "device.revoke",
        "session.revoke",
        "invitation.revoke",
      ];
      if (!allowed.includes(request.action)) fail(400, "INVALID_COMMAND");
      return within(token, schoolId, context, async (c, actor) => {
        await c.query("SELECT id FROM schools WHERE id=$1 FOR UPDATE", [
          schoolId,
        ]);
        const hash = createHash("sha256")
          .update(JSON.stringify(normalize(request)))
          .digest("hex");
        const receipt = (
          await c.query(
            "SELECT actor_id,request_hash,response FROM people_commands WHERE school_id=$1 AND operation_id=$2",
            [schoolId, request.operationId],
          )
        ).rows[0];
        if (receipt) {
          if (receipt.actor_id !== actor || receipt.request_hash !== hash)
            fail(409, "OPERATION_REUSED");
          return receipt.response;
        }
        const { action, subjectId: id, input } = request;
        let result;
        if (action === "department.create") {
          v.fields(input, ["name"]);
          const name = v.text(input.name, 100);
          await c.query(
            "INSERT INTO employee_departments(id,school_id,name) VALUES($1,$2,$3)",
            [id, schoolId, name],
          );
          result = { id, name };
        } else if (
          action === "employee.create" ||
          action === "employee.update"
        ) {
          const keys = [
            "employeeNumber",
            "firstName",
            "lastName",
            "email",
            "phone",
            "departmentId",
            "position",
            "startDate",
            "reason",
            "effectiveOn",
          ];
          v.fields(
            input,
            action === "employee.update" ? [...keys, "version"] : keys,
          );
          const prior =
            action === "employee.update"
              ? await employee(c, schoolId, id, input.version)
              : null;
          const number = v.text(input.employeeNumber, 50),
            first = v.text(input.firstName, 100),
            last = v.text(input.lastName, 100),
            email = input.email ? v.email(input.email) : null,
            phone = optional(input.phone, 50),
            position = optional(input.position),
            start = date(input.startDate, true),
            effective = date(input.effectiveOn),
            reason = v.text(input.reason, 500);
          const department = input.departmentId || null;
          if (department) {
            v.uuid(department);
            if (
              !(
                await c.query(
                  "SELECT 1 FROM employee_departments WHERE school_id=$1 AND id=$2 AND active",
                  [schoolId, department],
                )
              ).rowCount
            )
              fail(400, "INVALID_DEPARTMENT");
          }
          if (
            prior &&
            prior.status !== "draft" &&
            (!department || !position || !start)
          )
            fail(400, "EMPLOYEE_ACTIVATION_FIELDS_REQUIRED");
          if (prior?.endDate && (!start || start > prior.endDate))
            fail(400, "INVALID_DATE_RANGE");
          if (prior)
            await c.query(
              "UPDATE employees SET employee_number=$3,first_name=$4,last_name=$5,email=$6,phone=$7,department_id=$8,position=$9,start_date=$10,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
              [
                schoolId,
                id,
                number,
                first,
                last,
                email,
                phone,
                department,
                position,
                start,
              ],
            );
          else
            await c.query(
              "INSERT INTO employees(id,school_id,employee_number,first_name,last_name,email,phone,department_id,position,start_date) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
              [
                id,
                schoolId,
                number,
                first,
                last,
                email,
                phone,
                department,
                position,
                start,
              ],
            );
          result = await employee(c, schoolId, id);
          await c.query(
            "INSERT INTO employee_events(school_id,employee_id,actor_id,event,reason,effective_on,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7)",
            [schoolId, id, actor, action, reason, effective, result],
          );
        } else {
          const row = await employee(c, schoolId, id, input.version);
          if (!Number.isSafeInteger(input.version))
            fail(400, "EMPLOYEE_VERSION_REQUIRED");
          const reason = v.text(input.reason, 500);
          if (action === "employee.status") {
            v.fields(input, ["version", "reason", "status", "effectiveOn"]);
            const effective = date(input.effectiveOn);
            const transitions = {
              draft: ["active"],
              active: ["suspended", "ended"],
              suspended: ["active", "ended"],
              ended: [],
            };
            if (!transitions[row.status].includes(input.status))
              fail(409, "INVALID_EMPLOYEE_TRANSITION");
            if (
              input.status === "active" &&
              (!row.departmentId || !row.position || !row.startDate)
            )
              fail(400, "EMPLOYEE_ACTIVATION_FIELDS_REQUIRED");
            if (row.startDate && effective < row.startDate)
              fail(400, "INVALID_DATE_RANGE");
            if (effective > schoolDate())
              fail(400, "FUTURE_EMPLOYMENT_TRANSITION");
            if (["suspended", "ended"].includes(input.status) && row.userId) {
              await protect(c, schoolId, actor, row.userId);
              // Remove employee workspaces; a separately linked student workspace survives.
              await c.query(
                "DELETE FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace IN ('admin','tutor')",
                [schoolId, row.userId],
              );
              const remaining = Number(
                (
                  await c.query(
                    "SELECT count(*) FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='student'",
                    [schoolId, row.userId],
                  )
                ).rows[0].count,
              );
              await c.query(
                "UPDATE memberships SET active=$3,legacy_access=false WHERE school_id=$1 AND user_id=$2",
                [schoolId, row.userId, remaining > 0],
              );
              await invalidate(c, schoolId, row.userId, true);
            }
            await c.query(
              "UPDATE invitations SET revoked_at=COALESCE(revoked_at,now()) WHERE school_id=$1 AND employee_id=$2 AND accepted_at IS NULL",
              [schoolId, id],
            );
            await c.query(
              "UPDATE employees SET status=$3,end_date=$4,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
              [
                schoolId,
                id,
                input.status,
                input.status === "ended" ? effective : null,
              ],
            );
            result = await employee(c, schoolId, id);
            await c.query(
              "INSERT INTO employee_events(school_id,employee_id,actor_id,event,reason,effective_on,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7)",
              [schoolId, id, actor, action, reason, effective, result],
            );
          } else if (action === "employee.rehire") {
            v.fields(input, [
              "version",
              "reason",
              "departmentId",
              "position",
              "effectiveOn",
            ]);
            if (row.status !== "ended")
              fail(409, "INVALID_EMPLOYEE_TRANSITION");
            const effective = date(input.effectiveOn),
              position = v.text(input.position, 100);
            v.uuid(input.departmentId);
            if (effective <= row.endDate || effective > schoolDate())
              fail(400, "INVALID_DATE_RANGE");
            if (
              !(
                await c.query(
                  "SELECT 1 FROM employee_departments WHERE school_id=$1 AND id=$2 AND active",
                  [schoolId, input.departmentId],
                )
              ).rowCount
            )
              fail(400, "INVALID_DEPARTMENT");
            await c.query(
              "UPDATE employees SET status='active',start_date=$3,end_date=NULL,department_id=$4,position=$5 WHERE school_id=$1 AND id=$2",
              [schoolId, id, effective, input.departmentId, position],
            );
            result = { rehired: true };
            await c.query(
              "INSERT INTO employee_events(school_id,employee_id,actor_id,event,reason,effective_on,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7)",
              [
                schoolId,
                id,
                actor,
                action,
                reason,
                effective,
                {
                  ...(await employee(c, schoolId, id)),
                  version: row.version + 1,
                },
              ],
            );
          } else if (action === "account.link") {
            v.fields(input, ["version", "reason", "userId"]);
            v.uuid(input.userId);
            if (row.userId) fail(409, "EMPLOYEE_ALREADY_LINKED");
            if (row.status !== "active") fail(409, "EMPLOYEE_INACTIVE");
            if (
              !(
                await c.query(
                  "SELECT 1 FROM memberships WHERE school_id=$1 AND user_id=$2",
                  [schoolId, input.userId],
                )
              ).rowCount
            )
              fail(400, "INVALID_ACCOUNT_LINK");
            await c.query(
              "UPDATE employees SET user_id=$3,version=version+1 WHERE school_id=$1 AND id=$2",
              [schoolId, id, input.userId],
            );
            result = { linked: true };
          } else if (action === "account.invite") {
            v.fields(input, ["version", "reason", "email", "assignment"]);
            if (row.status !== "active" || row.userId)
              fail(409, "EMPLOYEE_NOT_INVITABLE");
            await assignment(c, schoolId, input.assignment);
            const email = v.email(input.email),
              invitationToken = issueToken(),
              invitationId = randomUUID();
            await c.query(
              "UPDATE invitations SET revoked_at=COALESCE(revoked_at,now()) WHERE school_id=$1 AND employee_id=$2 AND accepted_at IS NULL",
              [schoolId, id],
            );
            await c.query(
              "INSERT INTO invitations(id,school_id,email,role,token_hash,created_by,expires_at,workspace_payload,employee_id) VALUES($1,$2,$3,'staff',$4,$5,now()+interval '24 hours',$6,$7)",
              [
                invitationId,
                schoolId,
                email,
                hashToken(invitationToken),
                actor,
                input.assignment,
                id,
              ],
            );
            await deliver(c, {
              recipient: email,
              kind: "staff-activation",
              token: invitationToken,
              schoolId,
              expiresAt: new Date(Date.now() + 86400000),
            });
            result = {
              invitationId,
              invitationToken,
              delivery: "operator-handoff",
            };
          } else if (action === "account.status") {
            v.fields(input, ["version", "reason", "active"]);
            if (typeof input.active !== "boolean" || !row.userId)
              fail(400, "INVALID_ACCOUNT");
            await protect(c, schoolId, actor, row.userId);
            if (input.active && row.status !== "active")
              fail(409, "EMPLOYEE_INACTIVE");
            await c.query(
              "UPDATE memberships SET active=$3 WHERE school_id=$1 AND user_id=$2",
              [schoolId, row.userId, input.active],
            );
            await invalidate(c, schoolId, row.userId, !input.active);
            result = { active: input.active };
          } else if (
            action === "assignment.set" ||
            action === "assignment.remove"
          ) {
            v.fields(
              input,
              action === "assignment.set"
                ? ["version", "reason", "assignment"]
                : ["version", "reason", "workspace"],
            );
            if (!row.userId) fail(400, "EMPLOYEE_NOT_LINKED");
            await protect(c, schoolId, actor, row.userId);
            if (action === "assignment.set") {
              if (row.status !== "active") fail(409, "EMPLOYEE_INACTIVE");
              await assignment(c, schoolId, input.assignment);
              const a = input.assignment;
              await c.query(
                "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids) VALUES($1,$2,$3,$4,$5) ON CONFLICT(school_id,user_id,workspace) DO UPDATE SET role=EXCLUDED.role,scope_ids=EXCLUDED.scope_ids",
                [schoolId, row.userId, a.workspace, a.role, a.scopeIds],
              );
            } else {
              if (!["admin", "tutor"].includes(input.workspace))
                fail(400, "INVALID_WORKSPACE");
              await c.query(
                "DELETE FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace=$3",
                [schoolId, row.userId, input.workspace],
              );
            }
            await c.query(
              "UPDATE memberships SET legacy_access=false WHERE school_id=$1 AND user_id=$2",
              [schoolId, row.userId],
            );
            await invalidate(c, schoolId, row.userId);
            result = { updated: true };
          } else if (action === "device.revoke") {
            v.fields(input, ["version", "reason", "deviceId"]);
            v.uuid(input.deviceId);
            if (!row.userId) fail(400, "EMPLOYEE_NOT_LINKED");
            await protect(c, schoolId, actor, row.userId);
            if (
              !(
                await c.query(
                  "UPDATE devices SET revoked_at=COALESCE(revoked_at,now()) WHERE school_id=$1 AND user_id=$2 AND id=$3",
                  [schoolId, row.userId, input.deviceId],
                )
              ).rowCount
            )
              fail(404, "NOT_FOUND");
            result = { revoked: true };
          } else if (action === "session.revoke") {
            v.fields(input, ["version", "reason", "sessionId"]);
            v.uuid(input.sessionId);
            if (!row.userId) fail(400, "EMPLOYEE_NOT_LINKED");
            await protect(c, schoolId, actor, row.userId);
            if (
              !(
                await c.query(
                  "UPDATE school_sessions ss SET revoked_at=COALESCE(ss.revoked_at,now()) FROM sessions s WHERE ss.session_id=s.id AND ss.school_id=$1 AND s.user_id=$2 AND s.id=$3",
                  [schoolId, row.userId, input.sessionId],
                )
              ).rowCount
            )
              fail(404, "NOT_FOUND");
            result = { revoked: true };
          } else if (action === "invitation.revoke") {
            v.fields(input, ["version", "reason", "invitationId"]);
            v.uuid(input.invitationId);
            if (
              !(
                await c.query(
                  "UPDATE invitations SET revoked_at=COALESCE(revoked_at,now()) WHERE school_id=$1 AND employee_id=$2 AND id=$3 AND accepted_at IS NULL",
                  [schoolId, id, input.invitationId],
                )
              ).rowCount
            )
              fail(404, "NOT_FOUND");
            result = { revoked: true };
          }
          if (action !== "employee.status")
            await c.query(
              "UPDATE employees SET version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
              [schoolId, id],
            );
          await audit(c, schoolId, actor, action, id, { reason });
        }
        if (
          action === "department.create" ||
          action === "employee.create" ||
          action === "employee.update"
        )
          await audit(c, schoolId, actor, action, id, {
            version: result.version ?? null,
          });
        // Never store handoff secrets in receipts. Lost invitation responses require reissue.
        const stored = { ...result };
        delete stored.invitationToken;
        await c.query(
          "INSERT INTO people_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [schoolId, request.operationId, actor, hash, stored],
        );
        return result;
      });
    },
  };
}

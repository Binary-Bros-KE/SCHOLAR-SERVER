import { createHash, randomUUID } from "node:crypto";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { hashPassword } from "./security.js";
import { schoolDate } from "./domain/index.js";
import { authorizeWebAdmin } from "./web-context.js";

// Plain employee and department management for the web admin. An employee can optionally sign in:
// the administrator sets their password, and their email is their login.
// The older /web/people commands (linking, scoped roles) remain for the archived desktop app.
// Access levels the server understands. A role's access level decides what the server permits.
export const ACCESS_LEVELS = ["super_admin", "registrar", "accountant", "reception", "academic_admin", "auditor", "tutor"];
// Built-in roles every institution starts with; their tabs default to everything the level allows.
const DEFAULT_ROLES = [
  ["super_admin", "Super admin"],
  ["registrar", "Registrar"],
  ["accountant", "Accountant"],
  ["reception", "Reception"],
  ["academic_admin", "Academic admin"],
  ["auditor", "Auditor"],
  ["tutor", "Tutor"],
];
const select = `e.id,e.employee_number AS "employeeNumber",e.first_name AS "firstName",e.last_name AS "lastName",e.email,e.phone,
 e.department_id AS "departmentId",e.position,e.employment_type AS "employmentType",e.status,e.start_date::text AS "startDate",e.end_date::text AS "endDate",e.version,
 e.user_id AS "userId",COALESCE(m.active,false) AS "canAccess",m.role AS "membershipRole",
 wa.role AS role,wa.role_id AS "roleId",sr.name AS "roleName"`;
// Assignments made before named roles map to the built-in role of the same access level.
const from = `employees e LEFT JOIN memberships m ON m.school_id=e.school_id AND m.user_id=e.user_id
 LEFT JOIN LATERAL (SELECT a.role,COALESCE(a.staff_role_id,(SELECT r.id FROM staff_roles r WHERE r.school_id=a.school_id AND r.key=a.role)) AS role_id
   FROM workspace_assignments a WHERE a.school_id=e.school_id AND a.user_id=e.user_id AND a.workspace IN ('admin','tutor') LIMIT 1) wa ON true
 LEFT JOIN staff_roles sr ON sr.school_id=e.school_id AND sr.id=wa.role_id`;
// Tab names are the sidebar's page names; the client decides which exist for each access level.
function tabsOf(x) {
  if (x === null) return null;
  if (
    !Array.isArray(x) ||
    x.length > 100 ||
    new Set(x).size !== x.length ||
    x.some((t) => typeof t !== "string" || !t.trim() || t.length > 60)
  )
    fail(400, "STAFF_INVALID_TABS");
  return x;
}
const text = (x, max, field, required = true) => {
  if (x === null || x === undefined || (typeof x === "string" && !x.trim())) {
    if (required) fail(400, "STAFF_INVALID_" + field);
    return null;
  }
  if (typeof x !== "string" || x.trim().length > max) fail(400, "STAFF_INVALID_" + field);
  return x.trim();
};
function civilDate(x) {
  const d = typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? new Date(x + "T00:00:00Z") : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== x) fail(400, "STAFF_INVALID_START_DATE");
  return x;
}
const passwordOf = (x) => {
  try {
    return v.password(x);
  } catch {
    fail(400, "STAFF_PASSWORD_TOO_SHORT");
  }
};

export function createStaffService(pool, { withSchool }) {
  const within = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        await authorizeWebAdmin(c, token, s, user.user_id, m, context);
        return work(c, user.user_id);
      },
      true,
    );
  async function department(c, s, id) {
    v.uuid(id);
    if (!(await c.query("SELECT 1 FROM employee_departments WHERE school_id=$1 AND id=$2 AND active", [s, id])).rowCount)
      fail(400, "STAFF_INVALID_DEPARTMENT");
    return id;
  }
  // Signs the person out of this institution and removes their staff roles.
  async function removeAccess(c, s, userId) {
    await c.query("DELETE FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace IN ('admin','tutor')", [s, userId]);
    await c.query("UPDATE memberships SET active=false,legacy_access=false,access_revision=access_revision+1 WHERE school_id=$1 AND user_id=$2", [s, userId]);
    await c.query("DELETE FROM workspace_snapshots WHERE school_id=$1 AND user_id=$2", [s, userId]);
    await c.query("UPDATE devices SET revoked_at=COALESCE(revoked_at,now()) WHERE school_id=$1 AND user_id=$2", [s, userId]);
    await c.query(
      "UPDATE school_sessions ss SET revoked_at=COALESCE(ss.revoked_at,now()) FROM sessions x WHERE ss.session_id=x.id AND ss.school_id=$1 AND x.user_id=$2",
      [s, userId],
    );
  }
  async function ensureRoles(c, s) {
    for (const [key, name] of DEFAULT_ROLES)
      await c.query(
        "INSERT INTO staff_roles(school_id,id,key,name,access) VALUES($1,$2,$3,$4,$3) ON CONFLICT DO NOTHING",
        [s, randomUUID(), key, name],
      );
  }
  async function staffRole(c, s, id) {
    v.uuid(id);
    const row = (await c.query("SELECT id,key,name,access,tabs,version FROM staff_roles WHERE school_id=$1 AND id=$2 FOR UPDATE", [s, id])).rows[0];
    if (!row) fail(400, "STAFF_INVALID_ROLE");
    return row;
  }
  async function setRole(c, s, userId, staffRoleRow) {
    const role = staffRoleRow.access,
      workspace = role === "tutor" ? "tutor" : "admin";
    // A student login cannot also be staff; moving between admin and tutor is a role change.
    if ((await c.query("SELECT 1 FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='student'", [s, userId])).rowCount)
      fail(409, "LOGIN_IS_STUDENT");
    await c.query("DELETE FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace IN ('admin','tutor') AND workspace<>$3", [s, userId, workspace]);
    await c.query(
      "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids,staff_role_id) VALUES($1,$2,$3,$4,'{}',$5) ON CONFLICT(school_id,user_id,workspace) DO UPDATE SET role=EXCLUDED.role,scope_ids='{}',staff_role_id=EXCLUDED.staff_role_id",
      [s, userId, workspace, role, staffRoleRow.id],
    );
    await c.query("UPDATE memberships SET active=true,legacy_access=false,access_revision=access_revision+1 WHERE school_id=$1 AND user_id=$2", [s, userId]);
    await c.query("DELETE FROM workspace_snapshots WHERE school_id=$1 AND user_id=$2", [s, userId]);
  }
  // Only a login that belongs to this institution alone can have its password or email changed here.
  async function ownedLogin(c, s, userId) {
    const n = Number((await c.query("SELECT count(*) FROM memberships WHERE user_id=$1", [userId])).rows[0].count);
    if (n !== 1) fail(409, "STAFF_LOGIN_SHARED");
  }
  // The owner and the signed-in administrator cannot lock themselves out from this page.
  async function protect(c, s, actor, row) {
    if (row.membershipRole === "owner") fail(403, "STAFF_OWNER_PROTECTED");
    if (row.userId && row.userId === actor) fail(409, "STAFF_CANNOT_CHANGE_SELF");
  }
  async function load(c, s, id, version) {
    v.uuid(id);
    const row = (await c.query(`SELECT ${select} FROM ${from} WHERE e.school_id=$1 AND e.id=$2 FOR UPDATE OF e`, [s, id])).rows[0];
    if (!row) fail(404, "STAFF_NOT_FOUND");
    if (version !== undefined && row.version !== version) fail(409, "STALE_EMPLOYEE");
    return row;
  }
  // Fields shared by create and edit. Department, job title and start date are required for active staff.
  function details(input) {
    return {
      employeeNumber: text(input.employeeNumber, 50, "NUMBER", false),
      firstName: text(input.firstName, 100, "NAME"),
      lastName: text(input.lastName, 100, "NAME"),
      email: input.email ? (() => { try { return v.email(input.email); } catch { fail(400, "STAFF_INVALID_EMAIL"); } })() : null,
      phone: text(input.phone, 50, "PHONE", false),
      position: text(input.position, 100, "POSITION"),
      startDate: civilDate(input.startDate),
      employmentType: ["official", "casual"].includes(input.employmentType)
        ? input.employmentType
        : fail(400, "STAFF_INVALID_EMPLOYMENT_TYPE"),
    };
  }
  function access(input, required) {
    if (typeof input.canAccess !== "boolean") fail(400, "INVALID_INPUT");
    if (!input.canAccess) return null;
    if (typeof input.roleId !== "string") fail(400, "STAFF_INVALID_ROLE");
    const password = input.password ? passwordOf(input.password) : null;
    if (required && !password) fail(400, "STAFF_PASSWORD_TOO_SHORT");
    return { roleId: input.roleId, password };
  }
  async function createLogin(c, s, email, name, password) {
    if ((await c.query("SELECT 1 FROM users WHERE email=$1 AND school_id=$2", [email, s])).rowCount) fail(409, "STAFF_EMAIL_IN_USE");
    const userId = randomUUID();
    await c.query("INSERT INTO users(id,email,name,password_hash,school_id) VALUES($1,$2,$3,$4,$5)", [userId, email, name, await hashPassword(password), s]);
    await c.query("INSERT INTO memberships(school_id,user_id,role,legacy_access) VALUES($1,$2,'staff',false)", [s, userId]);
    return userId;
  }
  async function nextNumber(c, s) {
    const max = (
      await c.query("SELECT max((substring(employee_number FROM '^EMP-([0-9]+)$'))::int) AS n FROM employees WHERE school_id=$1", [s])
    ).rows[0].n;
    return "EMP-" + String((max ?? 0) + 1).padStart(3, "0");
  }
  async function event(c, s, id, actor, name, snapshot) {
    await c.query(
      "INSERT INTO employee_events(school_id,employee_id,actor_id,event,reason,effective_on,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [s, id, actor, name, "", schoolDate(), snapshot],
    );
  }
  return {
    staffDirectory(token, s, context, query = {}) {
      const offset = Number(query.offset ?? 0),
        search = String(query.search ?? "").trim(),
        status = String(query.status || "current"),
        type = String(query.type || "all");
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000 || search.length > 100 || !["current", "ended", "all"].includes(status) || !["all", "official", "casual"].includes(type))
        fail(400, "INVALID_INPUT");
      return within(token, s, context, async (c) => {
        await ensureRoles(c, s);
        const rows = (
          await c.query(
            `SELECT ${select} FROM ${from} WHERE e.school_id=$1 AND ($4='all' OR ($4='ended')=(e.status='ended')) AND ($5='all' OR e.employment_type=$5)
             AND ($2='' OR position(lower($2) IN lower(concat_ws(' ',e.first_name,e.last_name,e.employee_number,e.email,e.position)))>0)
             ORDER BY e.status='ended',lower(e.first_name),lower(e.last_name),e.id LIMIT 51 OFFSET $3`,
            [s, search, offset, status, type],
          )
        ).rows;
        const stats = (
          await c.query(
            `SELECT count(*) FILTER (WHERE e.status<>'ended')::int AS current,count(*) FILTER (WHERE e.status='ended')::int AS ended,
             count(*) FILTER (WHERE e.status<>'ended' AND m.active)::int AS access,
             count(*) FILTER (WHERE e.status<>'ended' AND e.employment_type='official')::int AS official,
             count(*) FILTER (WHERE e.status<>'ended' AND e.employment_type='casual')::int AS casual FROM ${from} WHERE e.school_id=$1`,
            [s],
          )
        ).rows[0];
        const departments = (
          await c.query(
            "SELECT d.id,d.name,d.active,(SELECT count(*) FROM employees e WHERE e.school_id=d.school_id AND e.department_id=d.id AND e.status<>'ended')::int AS staff FROM employee_departments d WHERE d.school_id=$1 ORDER BY lower(d.name)",
            [s],
          )
        ).rows;
        const roles = (
          await c.query(
            `SELECT r.id,r.key,r.name,r.access,r.tabs,r.version,
              (SELECT count(*) FROM workspace_assignments a WHERE a.school_id=r.school_id AND (a.staff_role_id=r.id OR (a.staff_role_id IS NULL AND a.role=r.key)) AND a.workspace IN ('admin','tutor'))::int AS staff
             FROM staff_roles r WHERE r.school_id=$1 ORDER BY r.key IS NULL,array_position($2::text[],r.key),lower(r.name)`,
            [s, ACCESS_LEVELS],
          )
        ).rows;
        return { rows: rows.slice(0, 50), hasMore: rows.length > 50, stats, departments, roles, accessLevels: ACCESS_LEVELS };
      });
    },
    staffCommand(token, s, context, input) {
      v.fields(input, ["operationId", "action", "id", "version", "input"], ["operationId", "action", "input"]);
      v.uuid(input.operationId);
      const { action } = input,
        body = input.input;
      if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "INVALID_INPUT");
      // Passwords never reach the stored request hash.
      const { password, ...hashed } = body;
      const requestHash = createHash("sha256")
        .update(JSON.stringify({ ...input, input: { ...hashed, password: password ? true : undefined } }))
        .digest("hex");
      return within(token, s, context, async (c, actor) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,917))", [s]);
        const old = (await c.query("SELECT * FROM people_commands WHERE school_id=$1 AND operation_id=$2", [s, input.operationId])).rows[0];
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash) fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        await ensureRoles(c, s);
        let result;
        if (action === "role.create" || action === "role.update") {
          v.fields(body, action === "role.create" ? ["name", "access", "tabs"] : ["name", "tabs"]);
          const name = text(body.name, 60, "ROLE_NAME"),
            tabs = tabsOf(body.tabs);
          const before = action === "role.update" ? await staffRole(c, s, input.id) : null;
          if (before && before.version !== input.version) fail(409, "STALE_ROLE");
          if ((await c.query("SELECT 1 FROM staff_roles WHERE school_id=$1 AND lower(name)=lower($2) AND ($3::uuid IS NULL OR id<>$3)", [s, name, before?.id ?? null])).rowCount)
            fail(409, "STAFF_ROLE_EXISTS");
          if (before) {
            // Super admin always sees every tab, so nobody can lock the institution out.
            if (before.key === "super_admin" && tabs !== null) fail(409, "STAFF_ROLE_LOCKED");
            await c.query("UPDATE staff_roles SET name=$3,tabs=$4,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2", [s, before.id, name, tabs]);
            // Signed-in staff pick up the new tabs on their next page load.
            result = { id: before.id, name, access: before.access, tabs, version: before.version + 1 };
          } else {
            // Custom roles build on a staff access level; super admin stays a single built-in role.
            if (!ACCESS_LEVELS.includes(body.access) || body.access === "super_admin") fail(400, "STAFF_INVALID_ACCESS");
            const id = randomUUID();
            await c.query("INSERT INTO staff_roles(school_id,id,name,access,tabs) VALUES($1,$2,$3,$4,$5)", [s, id, name, body.access, tabs]);
            result = { id, name, access: body.access, tabs, version: 1 };
          }
        } else if (action === "role.delete") {
          v.fields(body, []);
          const role = await staffRole(c, s, input.id);
          if (role.key) fail(409, "STAFF_ROLE_BUILT_IN");
          if ((await c.query("SELECT 1 FROM workspace_assignments WHERE school_id=$1 AND staff_role_id=$2 LIMIT 1", [s, role.id])).rowCount)
            fail(409, "STAFF_ROLE_IN_USE");
          await c.query("DELETE FROM staff_roles WHERE school_id=$1 AND id=$2", [s, role.id]);
          result = { deleted: true, name: role.name };
        } else if (action === "department.create" || action === "department.update") {
          v.fields(body, action === "department.create" ? ["name"] : ["name", "active"]);
          const name = text(body.name, 100, "DEPARTMENT_NAME");
          const clash = (
            await c.query("SELECT 1 FROM employee_departments WHERE school_id=$1 AND lower(name)=lower($2) AND ($3::uuid IS NULL OR id<>$3)", [
              s,
              name,
              action === "department.update" ? v.uuid(input.id) : null,
            ])
          ).rowCount;
          if (clash) fail(409, "STAFF_DEPARTMENT_EXISTS");
          if (action === "department.create") {
            const id = randomUUID();
            await c.query("INSERT INTO employee_departments(id,school_id,name) VALUES($1,$2,$3)", [id, s, name]);
            result = { id, name, active: true };
          } else {
            if (typeof body.active !== "boolean") fail(400, "INVALID_INPUT");
            const r = await c.query("UPDATE employee_departments SET name=$3,active=$4 WHERE school_id=$1 AND id=$2", [s, input.id, name, body.active]);
            if (!r.rowCount) fail(404, "STAFF_DEPARTMENT_NOT_FOUND");
            result = { id: input.id, name, active: body.active };
          }
        } else if (action === "department.delete") {
          v.fields(body, []);
          v.uuid(input.id);
          if ((await c.query("SELECT 1 FROM employees WHERE school_id=$1 AND department_id=$2 LIMIT 1", [s, input.id])).rowCount)
            fail(409, "STAFF_DEPARTMENT_IN_USE");
          const r = await c.query("DELETE FROM employee_departments WHERE school_id=$1 AND id=$2", [s, input.id]);
          if (!r.rowCount) fail(404, "STAFF_DEPARTMENT_NOT_FOUND");
          result = { deleted: true };
        } else if (action === "employee.create") {
          v.fields(body, ["employeeNumber", "firstName", "lastName", "email", "phone", "departmentId", "position", "startDate", "employmentType", "canAccess", "roleId", "password"], [
            "firstName",
            "lastName",
            "departmentId",
            "position",
            "startDate",
            "canAccess",
          ]);
          const d = details(body),
            departmentId = await department(c, s, body.departmentId),
            login = access(body, true);
          if (login && !d.email) fail(400, "STAFF_EMAIL_REQUIRED");
          const id = randomUUID(),
            number = d.employeeNumber ?? (await nextNumber(c, s));
          const userId = login ? await createLogin(c, s, d.email, `${d.firstName} ${d.lastName}`, login.password) : null;
          if (login) await setRole(c, s, userId, await staffRole(c, s, login.roleId));
          await c.query(
            "INSERT INTO employees(id,school_id,employee_number,first_name,last_name,email,phone,department_id,position,start_date,status,user_id,employment_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'active',$11,$12)",
            [id, s, number, d.firstName, d.lastName, d.email, d.phone, departmentId, d.position, d.startDate, userId, d.employmentType],
          );
          result = await load(c, s, id);
          await event(c, s, id, actor, "employee.create", result);
        } else {
          if (!Number.isSafeInteger(input.version)) fail(400, "INVALID_INPUT");
          const row = await load(c, s, input.id, input.version);
          if (action === "employee.update") {
            v.fields(body, ["employeeNumber", "firstName", "lastName", "email", "phone", "departmentId", "position", "startDate", "employmentType", "canAccess", "roleId", "password"], [
              "employeeNumber",
              "firstName",
              "lastName",
              "departmentId",
              "position",
              "startDate",
              "canAccess",
            ]);
            if (row.status === "ended") fail(409, "STAFF_TERMINATED");
            const d = details(body),
              departmentId = await department(c, s, body.departmentId),
              login = access(body, !row.userId);
            const name = `${d.firstName} ${d.lastName}`;
            let userId = row.userId;
            if (login && !d.email) fail(400, "STAFF_EMAIL_REQUIRED");
            // Editing the owner's or your own details is fine; changing their access is not.
            if (row.userId && (row.membershipRole === "owner" || row.userId === actor) && (!login || login.roleId !== row.roleId || login.password))
              await protect(c, s, actor, row);
            if (login && !userId) userId = await createLogin(c, s, d.email, name, login.password);
            else if (userId && login) {
              // Changing the login's email or password is only allowed when no other institution shares it.
              const current = (await c.query("SELECT email FROM users WHERE id=$1", [userId])).rows[0];
              if (current.email !== d.email || login.password) await ownedLogin(c, s, userId);
              if (current.email !== d.email) {
                if ((await c.query("SELECT 1 FROM users WHERE email=$1 AND school_id=$2 AND id<>$3", [d.email, s, userId])).rowCount) fail(409, "STAFF_EMAIL_IN_USE");
                await c.query("UPDATE users SET email=$2 WHERE id=$1", [userId, d.email]);
              }
              await c.query("UPDATE users SET name=$2 WHERE id=$1", [userId, name]);
              if (login.password) {
                await c.query("UPDATE users SET password_hash=$2 WHERE id=$1", [userId, await hashPassword(login.password)]);
                await c.query("UPDATE sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1", [userId]);
              }
            }
            if (login) await setRole(c, s, userId, await staffRole(c, s, login.roleId));
            else if (userId && row.canAccess) await removeAccess(c, s, userId);
            await c.query(
              "UPDATE employees SET employee_number=$3,first_name=$4,last_name=$5,email=$6,phone=$7,department_id=$8,position=$9,start_date=$10,status='active',user_id=$11,employment_type=$12,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
              [s, row.id, d.employeeNumber ?? row.employeeNumber, d.firstName, d.lastName, d.email, d.phone, departmentId, d.position, d.startDate, userId, d.employmentType],
            );
            result = await load(c, s, row.id);
            await event(c, s, row.id, actor, "employee.update", result);
          } else if (action === "employee.terminate") {
            v.fields(body, []);
            if (row.status === "ended") fail(409, "STAFF_TERMINATED");
            await protect(c, s, actor, row);
            if (row.userId) await removeAccess(c, s, row.userId);
            const today = schoolDate(),
              end = row.startDate && row.startDate > today ? row.startDate : today;
            await c.query(
              "UPDATE employees SET status='ended',start_date=COALESCE(start_date,$3),end_date=$3,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2",
              [s, row.id, end],
            );
            result = await load(c, s, row.id);
            await event(c, s, row.id, actor, "employee.terminate", result);
          } else if (action === "employee.reinstate") {
            v.fields(body, []);
            if (row.status !== "ended") fail(409, "STAFF_NOT_TERMINATED");
            if (!row.departmentId || !row.position) fail(409, "STAFF_REINSTATE_DETAILS_REQUIRED");
            await c.query("UPDATE employees SET status='active',end_date=NULL,version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2", [s, row.id]);
            result = await load(c, s, row.id);
            await event(c, s, row.id, actor, "employee.reinstate", result);
          } else if (action === "employee.delete") {
            v.fields(body, []);
            await protect(c, s, actor, row);
            if (row.userId) await removeAccess(c, s, row.userId);
            await c.query("DELETE FROM employee_events WHERE school_id=$1 AND employee_id=$2", [s, row.id]);
            await c.query("DELETE FROM employees WHERE school_id=$1 AND id=$2", [s, row.id]);
            result = { deleted: true };
          } else fail(400, "INVALID_INPUT");
        }
        await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)", [
          s,
          actor,
          "staff." + action,
          input.id ?? result?.id ?? null,
          { name: result?.name ?? (result?.firstName ? `${result.firstName} ${result.lastName}` : undefined) },
        ]);
        await c.query("INSERT INTO people_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)", [
          s,
          input.operationId,
          actor,
          requestHash,
          result,
        ]);
        return result;
      });
    },
  };
}

import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";

test("staff: department CRUD, employees with optional sign-in, terminate, reinstate and delete", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const service = createService(pool),
    password = "Scholar staff fixture password!";
  const a = await service.provision({ schoolName: "Staff A", email: "a@staff.test", name: "Owner A", password });
  const b = await service.provision({ schoolName: "Staff B", email: "b@staff.test", name: "Owner B", password });
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + socket.address().port;
  await new Promise((r) => socket.close(r));
  const server = createApp({ service, webOnly: true, webOrigin: origin, authLimit: 100 });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  const base = "http://127.0.0.1:" + server.address().port;
  async function login(email, pass = password) {
    const r = await fetch(base + "/web/auth/login", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: pass }),
    });
    if (r.status !== 200) return null;
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const session = await (await fetch(base + "/web/session", { headers: { Cookie: cookie } })).json();
    return { cookie, csrf: session.csrfToken };
  }
  const owner = await login("a@staff.test"),
    other = await login("b@staff.test");
  function api(path, body, auth = owner, school = a.schoolId, extra = {}) {
    const q = new URLSearchParams({ schoolId: school, legacy: "true", workspace: "admin", ...extra });
    return fetch(base + "/web" + path + "?" + q, {
      method: body ? "POST" : "GET",
      headers: { Origin: origin, Cookie: auth.cookie, "Content-Type": "application/json", "X-Scholar-CSRF": auth.csrf },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  async function ok(r) {
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  }
  async function refused(r, status, error) {
    assert.equal(r.status, status, await r.clone().text());
    if (error) assert.equal((await r.json()).error, error);
  }
  const command = (action, input, extra = {}, auth = owner, school = a.schoolId) =>
    api("/staff/commands", { operationId: randomUUID(), action, input, ...extra }, auth, school);
  const list = async (status = "current") => ok(await api("/staff", null, owner, a.schoolId, { status }));
  const find = async (id) => (await list("all")).rows.find((r) => r.id === id);

  // Built-in roles are created on first use; employees are given a role by its id.
  const builtIn = (await list()).roles;
  assert.deepEqual(builtIn.map((r) => r.key), ["super_admin", "registrar", "accountant", "reception", "academic_admin", "auditor", "tutor"]);
  const roleOf = (key) => builtIn.find((r) => r.key === key).id;
  const training = await ok(await command("department.create", { name: "Training" }));
  const finance = await ok(await command("department.create", { name: "Finance" }));
  await refused(await command("department.create", { name: "training" }), 409, "STAFF_DEPARTMENT_EXISTS");
  await ok(await command("department.update", { name: "Accounts", active: true }, { id: finance.id }));
  assert.deepEqual((await list()).departments.map((d) => d.name), ["Accounts", "Training"]);
  await refused(await command("department.create", { name: "X" }, {}, other, a.schoolId), 403);

  const employee = (patch = {}) => ({
    firstName: "Faith",
    lastName: "Wanjiku",
    email: "faith@staff.test",
    phone: "0712345678",
    departmentId: training.id,
    position: "Barista trainer",
    startDate: "2026-01-05",
    employmentType: "official",
    canAccess: false,
    ...patch,
  });

  await t.test("an employee without access is active straight away and cannot sign in", async () => {
    const plain = await ok(await command("employee.create", employee({ email: null, firstName: "Peter" })));
    assert.equal(plain.status, "active");
    assert.equal(plain.canAccess, false);
    assert.match(plain.employeeNumber, /^EMP-\d{3}$/);
    await refused(await command("employee.create", employee({ departmentId: null })), 400);
    assert.equal(plain.employmentType, "official");
    await refused(await command("employee.create", employee({ employmentType: "intern" })), 400, "STAFF_INVALID_EMPLOYMENT_TYPE");
    const casual = await ok(await command("employee.create", employee({ email: null, firstName: "Otieno", employmentType: "casual" })));
    assert.equal(casual.employmentType, "casual");
    const typed = await ok(await api("/staff", null, owner, a.schoolId, { type: "casual" }));
    assert.deepEqual(typed.rows.map((r) => r.id), [casual.id]);
    assert.equal(typed.stats.casual, 1);
    assert.equal(typed.stats.official, 1);
  });

  let faith;
  await t.test("can access system creates a login with the chosen role", async () => {
    await refused(await command("employee.create", employee({ canAccess: true, roleId: roleOf("registrar"), password: "1234" })), 400, "STAFF_PASSWORD_TOO_SHORT");
    await refused(await command("employee.create", employee({ canAccess: true, roleId: roleOf("registrar"), password: "long enough password", email: null })), 400, "STAFF_EMAIL_REQUIRED");
    await refused(await command("employee.create", employee({ canAccess: true, roleId: roleOf("registrar"), password: "long enough password", email: "a@staff.test" })), 409, "STAFF_EMAIL_IN_USE");
    faith = await ok(await command("employee.create", employee({ canAccess: true, roleId: roleOf("registrar"), password: "faith initial password" })));
    assert.equal(faith.canAccess, true);
    assert.equal(faith.role, "registrar");
    const stored = (await pool.query("SELECT request_hash,response FROM people_commands WHERE school_id=$1", [a.schoolId])).rows;
    assert.doesNotMatch(JSON.stringify(stored), /faith initial password/);
    const session = await login("faith@staff.test", "faith initial password");
    assert.ok(session, "The employee signs in with email and password");
    const q = { legacy: "false" };
    assert.equal((await api("/applications", null, session, a.schoolId, q)).status, 200, "Registrars reach applications");
    assert.equal((await api("/admission-settings", null, session, a.schoolId, q)).status, 403, "but not super-admin settings");
    // A new password replaces the old one and ends existing sessions.
    const current = await find(faith.id);
    await ok(await command("employee.update", { ...employee({ canAccess: true, roleId: roleOf("accountant"), password: "faith second password" }), employeeNumber: current.employeeNumber }, { id: faith.id, version: current.version }));
    assert.equal(await login("faith@staff.test", "faith initial password"), null);
    assert.ok(await login("faith@staff.test", "faith second password"));
    assert.equal((await find(faith.id)).role, "accountant");
  });

  await t.test("a five-digit PIN is a valid password", async () => {
    const kevin = await ok(await command("employee.create", employee({ firstName: "Kevin", email: "kevin@staff.test", canAccess: true, roleId: roleOf("reception"), password: "12345" })));
    assert.equal(kevin.canAccess, true);
    assert.ok(await login("kevin@staff.test", "12345"));
  });

  await t.test("custom roles carry their tabs to the signed-in employee", async () => {
    const front = await ok(await command("role.create", { name: "Front office", access: "reception", tabs: ["Students"] }));
    await refused(await command("role.create", { name: "front office", access: "reception", tabs: null }), 409, "STAFF_ROLE_EXISTS");
    await refused(await command("role.create", { name: "Boss", access: "super_admin", tabs: null }), 400, "STAFF_INVALID_ACCESS");
    await refused(await command("role.update", { name: "Super admin", tabs: ["Students"] }, { id: roleOf("super_admin"), version: 1 }), 409, "STAFF_ROLE_LOCKED");
    await refused(await command("role.delete", {}, { id: roleOf("registrar") }), 409, "STAFF_ROLE_BUILT_IN");
    const mercy = await ok(await command("employee.create", employee({ firstName: "Mercy", email: "mercy@staff.test", canAccess: true, roleId: front.id, password: "mercy1" })));
    assert.equal(mercy.roleName, "Front office");
    assert.equal(mercy.role, "reception", "The server grants the role's access level");
    const session = await login("mercy@staff.test", "mercy1");
    const context = async () =>
      (await ok(await api("/workspace", null, session, a.schoolId, { legacy: "false" }))).context;
    assert.deepEqual((await context()).tabs, ["Students"]);
    assert.equal((await context()).roleName, "Front office");
    await ok(await command("role.update", { name: "Front desk", tabs: ["Students", "Classes"] }, { id: front.id, version: front.version }));
    assert.deepEqual((await context()).tabs, ["Students", "Classes"], "Tab changes apply on the next page load");
    // Built-in roles show everything their level allows until someone edits them.
    assert.equal((await ok(await api("/workspace", null, owner))).context.tabs, null);
    await refused(await command("role.delete", {}, { id: front.id }), 409, "STAFF_ROLE_IN_USE");
    const spare = await ok(await command("role.create", { name: "Spare", access: "auditor", tabs: [] }));
    await ok(await command("role.delete", {}, { id: spare.id }));
    assert.equal((await list()).roles.some((r) => r.id === spare.id), false);
    await refused(await command("role.create", { name: "X", access: "reception", tabs: null }, {}, other, a.schoolId), 403);
  });

  await t.test("turning access off, terminating and reinstating", async () => {
    let row = await find(faith.id);
    await ok(await command("employee.update", { ...employee(), employeeNumber: row.employeeNumber }, { id: faith.id, version: row.version }));
    row = await find(faith.id);
    assert.equal(row.canAccess, false);
    const session = await login("faith@staff.test", "faith second password");
    if (session) assert.notEqual((await api("/applications", null, session, a.schoolId, { legacy: "false" })).status, 200);
    // Access comes back without a new password, because the login already exists.
    await ok(await command("employee.update", { ...employee({ canAccess: true, roleId: roleOf("tutor") }), employeeNumber: row.employeeNumber }, { id: faith.id, version: row.version }));
    row = await find(faith.id);
    assert.equal(row.role, "tutor");
    await ok(await command("employee.terminate", {}, { id: faith.id, version: row.version }));
    row = await find(faith.id);
    assert.equal(row.status, "ended");
    assert.equal(row.canAccess, false);
    assert.ok(row.endDate);
    assert.equal((await list("ended")).rows[0].id, faith.id);
    await refused(await command("employee.update", { ...employee(), employeeNumber: row.employeeNumber }, { id: faith.id, version: row.version }), 409, "STAFF_TERMINATED");
    await ok(await command("employee.reinstate", {}, { id: faith.id, version: row.version }));
    row = await find(faith.id);
    assert.equal(row.status, "active");
    assert.equal(row.endDate, null);
  });

  await t.test("departments in use cannot be deleted; employees can", async () => {
    await refused(await command("department.delete", {}, { id: training.id }), 409, "STAFF_DEPARTMENT_IN_USE");
    await ok(await command("department.delete", {}, { id: finance.id }));
    const row = await find(faith.id);
    await refused(await command("employee.delete", {}, { id: faith.id, version: row.version }, other, b.schoolId), 404, "STAFF_NOT_FOUND");
    await ok(await command("employee.delete", {}, { id: faith.id, version: row.version }));
    assert.equal(await find(faith.id), undefined);
    assert.deepEqual((await ok(await api("/staff", null, other, b.schoolId))).rows, []);
  });
});

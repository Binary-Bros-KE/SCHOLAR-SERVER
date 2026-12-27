import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { members } from "./member-fixture.js";

test(
  "payment methods: built-ins once per institution, full CRUD for Super Admins only",
  { timeout: 120000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar payment methods fixture password!";
    const a = await service.provision({ schoolName: "Pay A", email: "a@pay.test", name: "Owner A", password });
    const b = await service.provision({ schoolName: "Pay B", email: "b@pay.test", name: "Owner B", password });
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
    async function login(email) {
      const r = await fetch(base + "/web/auth/login", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(r.status, 200);
      const cookie = r.headers.get("set-cookie").split(";")[0];
      const session = await (await fetch(base + "/web/session", { headers: { Cookie: cookie } })).json();
      return { cookie, csrf: session.csrfToken };
    }
    const owner = await login("a@pay.test"),
      other = await login("b@pay.test");
    function api(path, body, auth = owner, school = a.schoolId, legacy = "true") {
      const q = new URLSearchParams({ schoolId: school, legacy, workspace: "admin" });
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
    const list = async (auth, school) => (await ok(await api("/payment-methods", null, auth, school))).rows;
    const command = (body, auth, school) => api("/payment-methods/commands", { operationId: randomUUID(), ...body }, auth, school);
    const equity = {
      name: "Equity paybill",
      referenceRequired: true,
      codeLabel: "Paybill no.",
      code: "283123098",
      secondaryLabel: "A/C no.",
      secondaryCode: "272883109",
      financeAccount: "bank",
      active: true,
    };

    await t.test("each institution starts with the built-in methods, added only once", async () => {
      const rows = await list();
      assert.deepEqual(
        rows.map((m) => [m.name, m.referenceRequired]),
        [["M-PESA", true], ["Cash", false], ["Cheque", true], ["Card (PDQ)", true], ["Pesapal", true]],
      );
      assert.equal((await list()).length, 5, "reading again does not add them twice");
      assert.equal((await list(other, b.schoolId)).length, 5, "every institution has its own");
    });

    let created;
    await t.test("create, edit and delete; names are unique; retries are safe and stale edits refused", async () => {
      const body = { action: "create", input: equity, operationId: randomUUID() };
      created = await ok(await api("/payment-methods/commands", body));
      assert.equal(created.code, "283123098");
      assert.equal(created.secondaryCode, "272883109");
      assert.equal((await ok(await api("/payment-methods/commands", body))).replayed, true);
      assert.equal((await list()).length, 6);
      await refused(await command({ action: "create", input: { ...equity, name: "EQUITY PAYBILL" } }), 409, "PAYMENT_METHOD_NAME_TAKEN");
      await refused(await command({ action: "create", input: { ...equity, name: " " } }), 400, "PAYMENT_METHOD_INVALID_NAME");
      const edited = await ok(
        await command({ action: "update", id: created.id, version: created.version, input: { ...equity, secondaryCode: "999", active: false } }),
      );
      assert.equal(edited.secondaryCode, "999");
      assert.equal(edited.active, false);
      await refused(
        await command({ action: "update", id: created.id, version: created.version, input: equity }),
        409,
        "STALE_PAYMENT_METHOD",
      );
      // Built-ins are editable too, and deleting one does not bring it back.
      const cash = (await list()).find((m) => m.name === "Cash");
      await ok(await command({ action: "update", id: cash.id, version: cash.version, input: { ...equity, name: "Cash at office", referenceRequired: false, code: "", codeLabel: "", secondaryCode: "", secondaryLabel: "" } }));
      const pesapal = (await list()).find((m) => m.name === "Pesapal");
      await ok(await command({ action: "delete", id: pesapal.id, version: pesapal.version }));
      const names = (await list()).map((m) => m.name);
      assert.ok(names.includes("Cash at office") && !names.includes("Cash") && !names.includes("Pesapal"));
      await ok(await command({ action: "delete", id: created.id, version: edited.version }));
      await refused(await command({ action: "delete", id: created.id, version: edited.version }), 404, "PAYMENT_METHOD_NOT_FOUND");
      const audit = (await pool.query("SELECT event FROM audit_events WHERE school_id=$1 AND event LIKE 'payment-method.%'", [a.schoolId])).rows;
      assert.deepEqual(audit.map((r) => r.event).sort(), ["payment-method.create", "payment-method.delete", "payment-method.delete", "payment-method.update", "payment-method.update"]);
    });

    await t.test("only Super Admins manage payment methods, and only their own institution's", async () => {
      const m = members(pool);
      await m.acceptInvitation({
        ...(await m.inviteWorkspace(null, a.schoolId, {
          email: "registrar@pay.test",
          assignment: { workspace: "admin", role: "registrar", scopeIds: [] },
        })),
        name: "Registrar",
        password,
      });
      const registrar = await login("registrar@pay.test");
      await refused(await api("/payment-methods", null, registrar, a.schoolId, "false"), 403);
      await refused(await command({ action: "create", input: equity }, registrar, a.schoolId), 403);
      await refused(await api("/payment-methods", null, other, a.schoolId), 403);
      const mine = (await list()).find((m) => m.name === "M-PESA");
      await refused(
        await command({ action: "update", id: mine.id, version: mine.version, input: { ...equity, name: "Stolen" } }, other, b.schoolId),
        404,
        "PAYMENT_METHOD_NOT_FOUND",
      );
    });
  },
);

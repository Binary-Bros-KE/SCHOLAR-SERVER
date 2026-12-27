import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { admissionDay } from "../src/domain/admissions.js";
import { members } from "./member-fixture.js";
import { recordTransaction, cancelSourceTransaction } from "../src/transactions.js";

test(
  "transactions: read-only list of money in and out from other actions; cancelled ones listed but not counted",
  { timeout: 120000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar transactions fixture password!";
    const a = await service.provision({ schoolName: "Money A", email: "a@money.test", name: "Owner A", password });
    const b = await service.provision({ schoolName: "Money B", email: "b@money.test", name: "Owner B", password });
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
    const owner = await login("a@money.test"),
      other = await login("b@money.test");
    function api(path, body, auth = owner, school = a.schoolId, legacy = "true") {
      const q = new URLSearchParams({ schoolId: school, legacy, workspace: "admin" });
      return fetch(base + "/web" + path + (path.includes("?") ? "&" : "?") + q, {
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
    const today = admissionDay();
    const list = async (filter = "all", search = "", auth, school, legacy, period = "month") =>
      ok(await api("/transactions?" + new URLSearchParams({ filter, search, period }), null, auth, school, legacy));
    // Transactions are written only by the actions that move money; these use the same functions.
    const write = async (school, fn) => {
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const r = await fn(c, school);
        await c.query("COMMIT");
        return r;
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      } finally {
        c.release();
      }
    };
    const entry = (patch = {}) => ({
      direction: "in",
      category: "event",
      amountMinor: 500000,
      occurredOn: today,
      description: "Graduation tickets",
      party: "Parents association",
      paymentMethod: "Cash",
      source: "test",
      sourceId: randomUUID(),
      ...patch,
    });
    const add = (patch, school = a.schoolId) => write(school, (c, sc) => recordTransaction(c, sc, a.ownerId, entry(patch)));

    let tickets;
    await t.test("money in and out from other actions are listed with numbers and totals", async () => {
      const first = await list();
      assert.equal(first.rows.length, 0);
      assert.deepEqual(Object.keys(first.categories.in), ["fee", "event", "other_income"]);
      tickets = await add({});
      assert.match(tickets.number, /^TXN-[0-9]{4}-000001$/);
      await add({ direction: "out", category: "expense", amountMinor: 120000, description: "Coffee beans", paymentMethod: "M-PESA", reference: "QGH7ABC" });
      await assert.rejects(add({ direction: "out", category: "event" }), (e) => e.code === "TRANSACTION_INVALID_CATEGORY");
      const all = await list();
      assert.equal(all.rows.length, 2);
      assert.deepEqual(
        { in: all.stats.inMinor, out: all.stats.outMinor, cancelled: all.stats.cancelled },
        { in: "500000", out: "120000", cancelled: 0 },
      );
      assert.deepEqual((await list("out")).rows.map((r) => r.description), ["Coffee beans"]);
      assert.deepEqual((await list("all", "graduation")).rows.map((r) => r.description), ["Graduation tickets"]);
    });

    await t.test("the page cannot record or cancel transactions", async () => {
      const r = await api("/transactions/commands", { operationId: randomUUID(), action: "record", input: entry() });
      assert.ok([401, 404].includes(r.status), "the old command route is gone: " + r.status);
      assert.equal((await list()).rows.length, 2);
    });

    await t.test("the page shows this month by default; older transactions are under all time", async () => {
      const [y, mo] = today.split("-").map(Number),
        lastMonth = `${mo === 1 ? y - 1 : y}-${String(mo === 1 ? 12 : mo - 1).padStart(2, "0")}-15`;
      await add({ occurredOn: lastMonth, description: "Last month's rent", direction: "out", category: "expense", amountMinor: 300000 });
      const month = await list();
      assert.equal(month.period, "month");
      assert.equal(month.monthStart, today.slice(0, 7) + "-01");
      assert.ok(!month.rows.some((r) => r.description === "Last month's rent"));
      assert.equal(month.stats.outMinor, "120000", "this month's totals leave older money out");
      assert.equal(month.matching, 2);
      assert.equal(month.older, 1);
      const all = await list("all", "", owner, a.schoolId, "true", "all");
      assert.equal(all.rows.length, 3);
      assert.equal(all.stats.outMinor, "420000");
      assert.equal(all.older, 0);
      // Paging on from this month's list continues with the older ones.
      const page = await ok(await api("/transactions?" + new URLSearchParams({ period: "all", offset: String(month.matching) })));
      assert.deepEqual(page.rows.map((r) => r.description), ["Last month's rent"]);
      await refused(await api("/transactions?period=week"), 400, "INVALID_INPUT");
    });

    await t.test("an undone action cancels its transaction: still listed, no longer counted", async () => {
      const source = (await pool.query("SELECT source,source_id FROM transactions WHERE school_id=$1 AND id=$2", [a.schoolId, tickets.id])).rows[0];
      await write(a.schoolId, (c, sc) => cancelSourceTransaction(c, sc, a.ownerId, source.source, source.source_id, "Event called off"));
      const after = await list();
      assert.equal(after.rows.length, 2, "cancelled transactions stay in the list");
      const cancelled = after.rows.find((r) => r.id === tickets.id);
      assert.equal(cancelled.status, "cancelled");
      assert.equal(cancelled.cancelReason, "Event called off");
      assert.equal(cancelled.cancelledBy, "Owner A");
      assert.equal(after.stats.inMinor, "0");
      assert.equal(after.stats.cancelled, 1);
      assert.deepEqual((await list("cancelled")).rows.map((r) => r.id), [tickets.id]);
      assert.equal((await list("in")).rows.length, 0);
    });

    await t.test("finance roles can view; other roles and other institutions are refused", async () => {
      const m = members(pool);
      const addMember = async (email, role) =>
        m.acceptInvitation({
          ...(await m.inviteWorkspace(null, a.schoolId, { email, assignment: { workspace: "admin", role, scopeIds: [] } })),
          name: role,
          password,
        });
      await addMember("auditor@money.test", "auditor");
      await addMember("accountant@money.test", "accountant");
      await addMember("registrar@money.test", "registrar");
      const auditor = await login("auditor@money.test"),
        accountant = await login("accountant@money.test"),
        registrar = await login("registrar@money.test");
      assert.equal((await list("all", "", auditor, a.schoolId, "false")).rows.length, 2);
      assert.equal((await list("all", "", accountant, a.schoolId, "false")).rows.length, 2);
      await refused(await api("/transactions", null, registrar, a.schoolId, "false"), 403);
      await refused(await api("/transactions", null, other, a.schoolId), 403);
      assert.equal((await list("all", "", other, b.schoolId)).rows.length, 0, "each institution has its own transactions");
    });
  },
);

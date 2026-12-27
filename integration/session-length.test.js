import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { hashToken } from "../src/security.js";

test("school sign-ins last a day from last use and survive closing the app", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const service = createService(pool),
    password = "Scholar session length fixture password!";
  await service.provision({ schoolName: "Session A", email: "a@session.test", name: "Owner A", password });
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
  const hoursLeft = async (token) =>
    Number((await pool.query("SELECT extract(epoch FROM expires_at-now())/3600 AS h FROM sessions WHERE token_hash=$1", [hashToken(token)])).rows[0].h);
  const r = await fetch(base + "/web/auth/login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "a@session.test", password }),
  });
  assert.equal(r.status, 200);
  const setCookie = r.headers.get("set-cookie"),
    cookie = setCookie.split(";")[0],
    token = cookie.split("=")[1];
  const session = () => fetch(base + "/web/session", { headers: { Cookie: cookie, Origin: origin } });

  await t.test("the cookie lasts a day, so closing the app does not sign out", async () => {
    assert.match(setCookie, /; Max-Age=86400(;|$)/);
    const left = await hoursLeft(token);
    assert.ok(left > 23.9 && left <= 24, String(left));
  });

  await t.test("using the app pushes the sign-in back to a full day, at most once an hour", async () => {
    let s = await session();
    assert.equal(s.status, 200);
    assert.equal(s.headers.get("set-cookie"), null, "a fresh sign-in is not renewed again");
    await pool.query("UPDATE sessions SET expires_at=now()+interval '2 hours' WHERE token_hash=$1", [hashToken(token)]);
    s = await session();
    assert.equal(s.status, 200);
    assert.match(s.headers.get("set-cookie") ?? "", /; Max-Age=86400(;|$)/);
    assert.ok((await hoursLeft(token)) > 23.9);
  });

  await t.test("a sign-in unused for a day has ended", async () => {
    await pool.query("UPDATE sessions SET expires_at=now()-interval '1 second' WHERE token_hash=$1", [hashToken(token)]);
    assert.equal((await session()).status, 401);
  });
});

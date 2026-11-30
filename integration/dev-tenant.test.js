import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { hashToken } from "../src/security.js";
import {
  assertDevelopmentDatabase,
  newDevelopmentTenant,
  setupDevelopmentTenant,
} from "../scripts/lib/development-tenant.mjs";
test(
  "local fixture uses real owner sessions, hashed licence redemption and stable idempotent records",
  { timeout: 120000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const config = newDevelopmentTenant();
    const first = await setupDevelopmentTenant(pool, config);
    const second = await setupDevelopmentTenant(pool, config);
    assert.deepEqual(second, first);
    for (const table of [
      "schools",
      "users",
      "platform_plans",
      "platform_invoices",
      "platform_licences",
      "platform_subscriptions",
    ])
      assert.equal(
        (await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n,
        1,
        table + " remains singular",
      );
    const licence = (
      await pool.query("SELECT token_hash,redeemed_at FROM platform_licences")
    ).rows[0];
    assert.equal(licence.token_hash, hashToken(config.SCHOLAR_DEV_LICENCE_KEY));
    assert.ok(licence.redeemed_at);
    const subscription = (
      await pool.query("SELECT version,status FROM platform_subscriptions")
    ).rows[0];
    assert.equal(subscription.version, 1);
    assert.equal(subscription.status, "active");
    assert.equal(
      (await pool.query("SELECT 1 FROM platform_payments")).rowCount,
      0,
    );
    assert.equal(
      (await pool.query("SELECT 1 FROM platform_operators")).rowCount,
      0,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT 1 FROM sync_records WHERE entity_type='student'",
        )
      ).rowCount,
      0,
    );
    const service = createService(pool),
      server = createApp({
        service,
        webOnly: true,
        webOrigin: "http://127.0.0.1:5173",
      });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    const base = "http://127.0.0.1:" + server.address().port,
      origin = "http://scholar-dev.localhost:5173";
    const login = await fetch(base + "/web/auth/login", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({
        email: config.SCHOLAR_DEV_OWNER_EMAIL,
        password: config.SCHOLAR_DEV_OWNER_PASSWORD,
      }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const session = await (
      await fetch(base + "/web/session", {
        headers: { Cookie: cookie, Origin: origin },
      })
    ).json();
    assert.equal(session.choices.length, 1);
    assert.equal(session.choices[0].role, "super_admin");
    assert.equal(session.tenant.id, first.schoolId);
    const workspace = await fetch(
      base +
        "/web/workspace?" +
        new URLSearchParams({
          schoolId: first.schoolId,
          workspace: "admin",
          legacy: "false",
        }),
      { headers: { Cookie: cookie, Origin: origin } },
    );
    assert.equal(workspace.status, 200, await workspace.clone().text());
    assert.equal(
      (
        await fetch(
          base +
            "/web/workspace?" +
            new URLSearchParams({
              schoolId: randomUUID(),
              workspace: "admin",
              legacy: "false",
            }),
          { headers: { Cookie: cookie, Origin: origin } },
        )
      ).status,
      403,
    );
    await pool.query(
      "UPDATE schools SET name='Manually edited development name' WHERE id=$1",
      [first.schoolId],
    );
    await setupDevelopmentTenant(pool, config);
    assert.equal(
      (await pool.query("SELECT name FROM schools")).rows[0].name,
      "Manually edited development name",
    );
    const conflict = { ...config, SCHOLAR_DEV_TENANT_ID: randomUUID() };
    await assert.rejects(
      setupDevelopmentTenant(pool, conflict),
      /DEV_TENANT_CONFIG_MISMATCH/,
    );
    await assert.rejects(
      setupDevelopmentTenant(pool, config, { nodeEnv: "production" }),
      /LOCAL_DEVELOPMENT_ONLY/,
    );
    for (const url of [
      "postgres://u:p@remote.example/school",
      "https://localhost/db",
    ])
      assert.throws(() => assertDevelopmentDatabase(url, "development"));
    const expired = {
      ...config,
      SCHOLAR_DEV_ENDS_AT: new Date(0).toISOString(),
    };
    await assert.rejects(
      setupDevelopmentTenant(pool, expired),
      /DEV_COVERAGE_EXPIRED/,
    );
  },
);

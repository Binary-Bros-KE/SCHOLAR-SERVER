import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";

async function withApp(options, run) {
  const server = createApp(options);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((r) => server.close(r));
  }
}
const preflight = (base, path, origin) =>
  fetch(base + path, {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type,x-scholar-csrf",
    },
  });

test("only the configured frontends and school subdomains get CORS approval", async () => {
  await withApp(
    {
      webOrigin: "http://localhost:5173",
      adminOrigin: "http://localhost:5174",
    },
    async (base) => {
      for (const [path, origin] of [
        ["/web/session", "http://localhost:5173"],
        ["/web/session", "http://greenfield.localhost:5173"],
        ["/admin/session", "http://localhost:5174"],
      ]) {
        const r = await preflight(base, path, origin);
        assert.equal(r.status, 204, origin);
        assert.equal(r.headers.get("access-control-allow-origin"), origin);
        assert.equal(r.headers.get("access-control-allow-credentials"), "true");
        assert.match(r.headers.get("access-control-allow-headers"), /X-Scholar-CSRF/);
      }
      for (const [path, origin] of [
        ["/web/session", "http://evil.example"],
        ["/web/session", "http://localhost:5174"],
        ["/admin/session", "http://localhost:5173"],
        ["/web/session", "http://greenfield.localhost:9999"],
      ]) {
        const r = await preflight(base, path, origin);
        assert.equal(r.status, 403, origin);
        assert.equal(r.headers.get("access-control-allow-origin"), null);
      }
      const health = await fetch(base + "/health", {
        headers: { Origin: "http://localhost:5173" },
      });
      assert.equal(health.headers.get("access-control-allow-origin"), null);
    },
  );
});

test("production accepts only https school subdomains of the tenant domain", async () => {
  await withApp(
    {
      webOrigin: "https://app.scholarmanagement.app",
      adminOrigin: "https://admin.scholarmanagement.app",
      secureCookies: true,
      tenantBaseDomain: "scholarmanagement.app",
    },
    async (base) => {
      assert.equal(
        (await preflight(base, "/web/session", "https://greenfield.scholarmanagement.app")).status,
        204,
      );
      for (const origin of [
        "http://greenfield.scholarmanagement.app",
        "https://greenfield.scholarmanagement.app:8443",
        "https://scholarmanagement.app.evil.example",
        "http://greenfield.localhost:5173",
      ])
        assert.equal((await preflight(base, "/web/session", origin)).status, 403, origin);
    },
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import { tenantRequestOrigin } from "../src/tenant-origin.js";
import { tenantSlug } from "../src/tenants.js";
test("tenant hosts are single-label, reserved-name checked and constrained to approved domains", () => {
  const origin = "http://127.0.0.1:5173";
  const get = (headers, secure = false, trust = false) =>
    tenantRequestOrigin(
      { headers, socket: { remoteAddress: "127.0.0.1" } },
      origin,
      "scholarmanagement.app",
      secure,
      trust,
    );
  assert.equal(
    get({ origin: "http://arobisca.localhost:5173" }).slug,
    "arobisca",
  );
  assert.equal(
    get({ origin: "https://arobisca.scholarmanagement.app" }, true).slug,
    "arobisca",
  );
  assert.equal(
    get({
      "x-scholar-tenant-host": "arobisca.localhost:5173",
      host: "127.0.0.1:3000",
    }).slug,
    "arobisca",
  );
  assert.equal(
    get(
      {
        "x-scholar-tenant-host": "arobisca.scholarmanagement.app",
        host: "api.scholarmanagement.app",
      },
      true,
      true,
    ).slug,
    "arobisca",
  );
  for (const bad of [
    "https://arobisca.scholarmanagement.app.attacker.test",
    "https://one.two.scholarmanagement.app",
    "https://dashboard.scholarmanagement.app",
    "http://arobisca.localhost:9999",
  ])
    assert.throws(() => get({ origin: bad }));
  // A bare request to the API's own host (Android fetching an app manifest) has no tenant;
  // the same name sent as an Origin is still refused.
  assert.equal(get({ host: "api.scholarmanagement.app" }, true).slug, null);
  assert.throws(() => get({ origin: "https://api.scholarmanagement.app" }, true));
  assert.throws(() => get({ host: "api.scholarmanagement.app", referer: "https://api.scholarmanagement.app/x" }, true));
  for (const slug of [
    "dashboard",
    "admin",
    "www",
    "api",
    "ab",
    "a-",
    "-abc",
    "UPPER",
    "a.b",
    "a".repeat(64),
  ])
    assert.throws(() => tenantSlug(slug));
  assert.equal(tenantSlug("arobisca"), "arobisca");
});
test("client-supplied tenant host headers are ignored unless a trusted proxy set them", () => {
  const spoofed = (secure, trust, remoteAddress) =>
    tenantRequestOrigin(
      {
        headers: {
          "x-scholar-tenant-host": secure
            ? "victim.scholarmanagement.app"
            : "victim.localhost:5173",
          host: secure ? "app.scholarmanagement.app" : "127.0.0.1:5173",
        },
        socket: { remoteAddress },
      },
      secure ? "https://app.scholarmanagement.app" : "http://127.0.0.1:5173",
      "scholarmanagement.app",
      secure,
      trust,
    );
  // Production without TRUST_PROXY, even over loopback, and development from another machine.
  assert.equal(spoofed(true, false, "127.0.0.1").slug, null);
  assert.equal(spoofed(true, false, "203.0.113.9").slug, null);
  assert.equal(spoofed(false, false, "203.0.113.9").slug, null);
  // Only a trusted proxy (which overwrites the header from Host) selects a tenant.
  assert.equal(spoofed(true, true, "10.0.0.2").slug, "victim");
  for (const bad of [
    "victim.scholarmanagement.app, other.scholarmanagement.app",
    "victim.scholarmanagement.app/evil",
    "user@victim.scholarmanagement.app",
  ])
    assert.equal(
      tenantRequestOrigin(
        {
          headers: {
            "x-scholar-tenant-host": bad,
            host: "app.scholarmanagement.app",
          },
          socket: { remoteAddress: "10.0.0.2" },
        },
        "https://app.scholarmanagement.app",
        "scholarmanagement.app",
        true,
        true,
      ).slug,
      null,
    );
});

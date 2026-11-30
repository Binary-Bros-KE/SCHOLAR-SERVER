import test from "node:test";
import assert from "node:assert/strict";
import { serverConfig } from "../src/config.js";
test("production web runtime requires HTTPS origin and PostgreSQL, without an offline signing key", () => {
  const env = {
    NODE_ENV: "production",
    SCHOLAR_WEB_ONLY: "true",
    DATABASE_URL: "postgresql://example",
    WEB_ORIGIN: "https://scholar.example.org",
    ADMIN_ORIGIN: "https://dashboard.scholar.example.org",
  };
  const config = serverConfig(env);
  assert.equal(config.webOnly, true);
  assert.equal(config.adminOrigin, env.ADMIN_ORIGIN);
  assert.throws(
    () => serverConfig({ ...env, ADMIN_ORIGIN: "" }),
    /DISTINCT_HTTPS_ADMIN_ORIGIN/,
  );
  assert.throws(
    () => serverConfig({ ...env, ADMIN_ORIGIN: env.WEB_ORIGIN }),
    /DISTINCT_HTTPS_ADMIN_ORIGIN/,
  );
  assert.equal(config.keyFile, undefined);
  assert.throws(
    () => serverConfig({ ...env, WEB_ORIGIN: "http://example.org" }),
    /HTTPS_WEB_ORIGIN/,
  );
  assert.throws(
    () => serverConfig({ ...env, DATABASE_URL: "" }),
    /DATABASE_REQUIRED/,
  );
  assert.throws(
    () => serverConfig({ ...env, WEB_ORIGIN: "https://example.org/path" }),
    /INVALID_WEB_ORIGIN/,
  );
});

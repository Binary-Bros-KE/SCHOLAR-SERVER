import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { readFile, writeFile } from "node:fs/promises";

export async function verifyRecovery(
  t,
  source,
  credentials = {
    email: "owner-a@admin.test",
    password: "Scholar Web Admin Test Password!",
  },
) {
  const { pool: target, directory } = await postgresFixture(t);
  const tools = process.env.PG_BIN || resolve("data/pg-tools");
  const backup = join(directory, "backup");
  const url = new URL(target.options.connectionString);
  function run(exe, args, env = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(exe, args, {
        env: { ...process.env, PG_BIN: tools, ...env },
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (b) => (output += b));
      child.stderr.on("data", (b) => (output += b));
      child.on("error", () => reject(new Error("Recovery tool unavailable")));
      child.on("exit", (code) =>
        code === 0
          ? resolve(output)
          : reject(
              new Error("Recovery command failed (credentials suppressed)"),
            ),
      );
    });
  }
  await run(
    process.execPath,
    ["scripts/database-backup.mjs", "backup", backup],
    { DATABASE_URL: source.options.connectionString },
  );
  await run(
    join(tools, process.platform === "win32" ? "pg_restore.exe" : "pg_restore"),
    [
      "--single-transaction",
      "--exit-on-error",
      "--no-owner",
      "--no-acl",
      "--dbname",
      decodeURIComponent(url.pathname.slice(1)),
      join(backup, "database.dump"),
    ],
    {
      PGHOST: url.hostname,
      PGPORT: url.port,
      PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password),
    },
  );
  await migrate(target);
  const tables = (
    await source.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename",
    )
  ).rows;
  for (const { tablename } of tables) {
    assert.match(tablename, /^[a-z_]+$/);
    const sql = `SELECT count(*)::text AS count, md5(COALESCE(string_agg(row_value, E'\\n' ORDER BY row_value),'')) AS digest FROM (SELECT to_jsonb(t)::text AS row_value FROM "${tablename}" t) x`;
    assert.deepEqual(
      (await target.query(sql)).rows,
      (await source.query(sql)).rows,
      `Restored contents differ: ${tablename}`,
    );
  }
  const sequenceSql =
    "SELECT sequencename,last_value::text FROM pg_sequences WHERE schemaname='public' ORDER BY sequencename";
  assert.deepEqual(
    (await target.query(sequenceSql)).rows,
    (await source.query(sequenceSql)).rows,
  );
  const restoredLogin = await createService(target).login(credentials);
  assert.ok(restoredLogin.accessToken);
  await assert.rejects(target.query("DELETE FROM audit_events"), /append-only/);
  // An empty table has no row trigger to fire; test the statement protection too.
  await assert.rejects(target.query("TRUNCATE platform_audit"), /append-only/);
  const before = (
    await target.query(
      "SELECT datname FROM pg_database WHERE datname LIKE 'scholar_restore_%'",
    )
  ).rows;
  const output = await run(
    process.execPath,
    ["scripts/database-backup.mjs", "drill", backup],
    {
      DATABASE_URL: source.options.connectionString,
      RESTORE_ADMIN_URL: target.options.connectionString,
    },
  );
  assert.match(output, /checks passed/);
  const manifestPath = join(backup, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  await writeFile(
    manifestPath,
    JSON.stringify({ ...manifest, sha256: "invalid" }),
  );
  await assert.rejects(
    run(process.execPath, ["scripts/database-backup.mjs", "drill", backup], {
      DATABASE_URL: source.options.connectionString,
      RESTORE_ADMIN_URL: target.options.connectionString,
    }),
  );
  assert.deepEqual(
    (
      await target.query(
        "SELECT datname FROM pg_database WHERE datname LIKE 'scholar_restore_%'",
      )
    ).rows,
    before,
  );
  t.diagnostic(
    `Verified complete contents of ${tables.length} restored public tables, migration checksums, audit protection, and disposable drill cleanup.`,
  );
  return target;
}

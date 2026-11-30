import { spawn } from "node:child_process";
import {
  mkdir,
  open,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { createPool, migrate } from "../src/database.js";

const problem = (message) =>
  Object.assign(new Error(message), { publicMessage: true });
const mode = process.argv[2];
const localTools = resolve("data/pg-tools");
const toolsDirectory =
  process.env.PG_BIN ||
  (process.platform === "win32" && existsSync(join(localTools, "pg_dump.exe"))
    ? localTools
    : null);
const tool = (name) =>
  toolsDirectory
    ? join(toolsDirectory, process.platform === "win32" ? name + ".exe" : name)
    : name;
function run(name, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(tool(name), args, {
      env: { ...process.env, PGCONNECT_TIMEOUT: "10", ...env },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    // Tool diagnostics can contain connection details. Return a bounded generic failure.
    let output = "";
    child.stdout.on("data", (b) => {
      output = (output + b).slice(0, 500);
    });
    child.stderr.resume();
    child.on("error", () =>
      reject(
        problem(
          `${name} unavailable. Install PostgreSQL client tools and set PG_BIN.`,
        ),
      ),
    );
    child.on("exit", (code) =>
      code === 0
        ? resolve(output.trim())
        : reject(
            problem(`${name} failed (exit ${code}); no credentials printed.`),
          ),
    );
  });
}
async function digest(file) {
  const h = createHash("sha256");
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest("hex");
}
function connection(raw) {
  const u = new URL(raw);
  if (
    !["postgres:", "postgresql:"].includes(u.protocol) ||
    !u.hostname ||
    !u.pathname.slice(1)
  )
    throw problem("Invalid PostgreSQL connection configuration");
  // libpq receives credentials only through the child environment, never argv.
  return {
    PGHOST: u.hostname,
    PGPORT: u.port || "5432",
    PGUSER: decodeURIComponent(u.username),
    PGPASSWORD: decodeURIComponent(u.password),
    PGDATABASE: decodeURIComponent(u.pathname.slice(1)),
    PGSSLMODE: u.searchParams.get("sslmode") || "prefer",
  };
}
async function main() {
  if (!["backup", "drill", "preflight"].includes(mode))
    throw problem(
      "Usage: database-backup.mjs preflight | backup <new-directory> | drill <backup-directory>",
    );
  const versions = await Promise.all([
    run("pg_dump", ["--version"]),
    run("pg_restore", ["--version"]),
  ]);
  if (mode === "preflight") {
    console.log(versions.join("\n"));
    return;
  }
  const directory = resolve(process.argv[3] || "");
  if (!process.argv[3])
    throw problem("An explicit backup directory is required");
  if (mode === "backup") {
    if (!process.env.DATABASE_URL) throw problem("DATABASE_URL is required");
    const env = connection(process.env.DATABASE_URL);
    await mkdir(directory, { recursive: false, mode: 0o700 });
    const partial = join(directory, "database.partial"),
      archive = join(directory, "database.dump");
    // Reserve without overwriting any existing archive. Directory must be new.
    await (await open(partial, "wx", 0o600)).close();
    await run(
      "pg_dump",
      ["--format=custom", "--no-owner", "--no-acl", "--file", partial],
      env,
    );
    await rename(partial, archive);
    const info = await stat(archive);
    await writeFile(
      join(directory, "manifest.json"),
      JSON.stringify(
        {
          format: 1,
          createdAt: new Date().toISOString(),
          sha256: await digest(archive),
          bytes: info.size,
          tools: versions,
        },
        null,
        2,
      ),
      { flag: "wx", mode: 0o600 },
    );
    console.log(
      "Backup created. Contains all tenant data and authentication secrets; protect and encrypt it before off-machine storage. Run a restore drill before relying on it.",
    );
  } else {
    if (!process.env.RESTORE_ADMIN_URL)
      throw problem(
        "RESTORE_ADMIN_URL must point to a separate local PostgreSQL instance",
      );
    if (!process.env.DATABASE_URL)
      throw problem("DATABASE_URL is required to identify the source instance");
    const endpoint = (raw) => {
      const u = new URL(raw);
      const host = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)
        ? "loopback"
        : u.hostname;
      return host + ":" + (u.port || "5432");
    };
    const admin = new URL(process.env.RESTORE_ADMIN_URL);
    if (!["127.0.0.1", "localhost", "[::1]"].includes(admin.hostname))
      throw problem("Drills require a local isolated PostgreSQL instance");
    if (
      process.env.DATABASE_URL &&
      endpoint(process.env.DATABASE_URL) === endpoint(admin.href)
    )
      throw problem(
        "Restore instance must use a different host/port from the source",
      );
    const archive = join(directory, "database.dump"),
      manifest = JSON.parse(
        await readFile(join(directory, "manifest.json"), "utf8"),
      );
    if (
      manifest.format !== 1 ||
      manifest.sha256 !== (await digest(archive)) ||
      manifest.bytes !== (await stat(archive)).size
    )
      throw problem("Backup integrity verification failed");
    const db = "scholar_restore_" + randomUUID().replaceAll("-", "");
    const control = createPool(admin.href);
    let created = false,
      target;
    try {
      await control.query(`CREATE DATABASE "${db}"`);
      created = true;
      const url = new URL(admin);
      url.pathname = "/" + db;
      await run(
        "pg_restore",
        [
          "--exit-on-error",
          "--single-transaction",
          "--no-owner",
          "--no-acl",
          "--dbname",
          db,
          archive,
        ],
        connection(url.href),
      );
      target = createPool(url.href);
      await migrate(target);
      const { rows } = await target.query(
        "SELECT count(*)::text AS journals_out_of_balance FROM (SELECT j.school_id,j.id FROM finance_journals j LEFT JOIN finance_entries e ON e.school_id=j.school_id AND e.journal_id=j.id GROUP BY j.school_id,j.id HAVING count(e.account)<2 OR sum(e.movement_minor)<>0) x",
      );
      if (rows[0].journals_out_of_balance !== "0")
        throw problem("Restored finance journals do not balance");
      console.log(
        "Restore, migration checksum verification and finance balance checks passed in a disposable database. Application sign-in and record sampling remain required.",
      );
    } finally {
      try {
        await target?.end();
        if (created) await control.query(`DROP DATABASE "${db}" WITH (FORCE)`);
      } finally {
        await control.end();
      }
    }
  }
}
main().catch((e) => {
  console.error(
    e.publicMessage
      ? e.message
      : "Database operation failed; inspect configuration privately.",
  );
  process.exitCode = 1;
});

import EmbeddedPostgres from "embedded-postgres";
import { mkdir, readFile, writeFile, access } from "node:fs/promises";
import { resolve, join } from "node:path";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { createPool } from "../src/database.js";
const dir = resolve("data/local-postgres");
await mkdir(dir, { recursive: true });
const file = join(dir, "config.json");
let config;
try {
  config = JSON.parse(await readFile(file, "utf8"));
} catch (e) {
  if (e.code !== "ENOENT") throw e;
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const port = socket.address().port;
  await new Promise((r) => socket.close(r));
  config = { port, password: randomBytes(32).toString("hex") };
  await writeFile(file, JSON.stringify(config), { flag: "wx", mode: 0o600 });
}
const db = new EmbeddedPostgres({
  databaseDir: join(dir, "database"),
  port: config.port,
  user: "scholar_local",
  password: config.password,
  persistent: true,
  authMethod: "scram-sha-256",
  autoRehydrateSymlinks: true,
  initdbFlags: ["--encoding=UTF8", "--locale=C"],
  postgresFlags: ["-h", "127.0.0.1"],
  onLog: () => {},
  onError: () => {},
});
try {
  await access(join(dir, "database", "PG_VERSION"));
} catch {
  await db.initialise();
}
let alreadyRunning = false;
const probe = createPool(
  `postgresql://scholar_local:${config.password}@127.0.0.1:${config.port}/postgres`,
);
try {
  await probe.query("SELECT 1");
  alreadyRunning = true;
} catch {
} finally {
  await probe.end();
}
if (!alreadyRunning) await db.start();
const envPath = resolve(".env");
try {
  await writeFile(
    envPath,
    `HOST=127.0.0.1\nPORT=3000\nWEB_ORIGIN=http://localhost:5173\nADMIN_ORIGIN=http://localhost:5174\nDATABASE_URL=postgresql://scholar_local:${config.password}@127.0.0.1:${config.port}/postgres\n`,
    { flag: "wx", mode: 0o600 },
  );
  console.log("Created ignored .env for the local database.");
} catch (e) {
  if (e.code !== "EEXIST") throw e;
  console.log("Existing .env preserved.");
}
if (alreadyRunning) {
  console.log(
    "The existing local PostgreSQL process is already running; no second process was started.",
  );
} else {
  console.log(
    `Scholar local PostgreSQL is running on 127.0.0.1:${config.port}. Data persists in data/local-postgres. Keep this terminal running.`,
  );
  let closing = false;
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, async () => {
      if (closing) return;
      closing = true;
      await db.stop();
      process.exit(0);
    });
  setInterval(() => {}, 60000);
}

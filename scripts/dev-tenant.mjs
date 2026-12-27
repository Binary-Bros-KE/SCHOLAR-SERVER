import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { createPool, migrate } from "../src/database.js";
import {
  assertDevelopmentDatabase,
  newDevelopmentTenant,
  setupDevelopmentTenant,
} from "./lib/development-tenant.mjs";
if (existsSync(".env")) process.loadEnvFile(".env");
const file = ".env.development-tenant.local";
let pool;
try {
  assertDevelopmentDatabase(process.env.DATABASE_URL, process.env.NODE_ENV);
  let config;
  if (existsSync(file)) config = parseEnv(await readFile(file, "utf8"));
  else {
    config = newDevelopmentTenant();
    await writeFile(
      file,
      "# Local development credentials only. Keep private; never deploy or commit.\n" +
        Object.entries(config)
          .map(([k, value]) => k + "=" + JSON.stringify(value))
          .join("\n") +
        "\n",
      { flag: "wx", mode: 0o600 },
    );
  }
  pool = createPool(process.env.DATABASE_URL);
  await migrate(pool);
  const result = await setupDevelopmentTenant(pool, config);
  console.log(
    `Development tenant ready: ${result.schoolId}\nOpen http://${result.slug}.localhost:5173\nOwner email: ${result.email}\nPassword and tenant ID: SERVER/${file}\nPermanent licence key: ADMIN > Tenants > tenant profile\nCoverage ends: ${result.endsAt}\nExisting data and passwords are preserved on repeat runs.`,
  );
} catch (e) {
  console.error(
    "Development tenant setup failed:",
    e.code ??
      (e.message?.match(/^[A-Z_]+$/) ? e.message : "LOCAL_SETUP_FAILED"),
  );
  process.exitCode = 1;
} finally {
  await pool?.end();
}

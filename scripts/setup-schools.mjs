// Creates the first client institutions with fixed addresses, the same way Tenants in ADMIN does:
// each is owned by the setup login (systeminit@gmail.com / 000000) and starts on a year's trial.
// Run once after setup:platform; schools that already exist are skipped. Each address must also
// be listed in REACT/wrangler.jsonc.
import { readSecret } from "../src/config.js";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createPool, migrate } from "../src/database.js";
import { createTenantService, defaultLogin } from "../src/tenants.js";
if (existsSync(".env")) process.loadEnvFile(".env");
if (!readSecret("DATABASE_URL"))
  throw new Error("Start npm run dev:db or configure .env first.");
const schools = [
  { slug: "arobisca", name: "Arobisca" },
  { slug: "zoezi", name: "Zoezi" },
  { slug: "goldchild", name: "Goldchild" },
];
let pool;
try {
  pool = createPool(readSecret("DATABASE_URL"));
  await migrate(pool);
  // The audit entry needs an operator; the first one enabled with setup:platform is used.
  const actor = (
    await pool.query(
      "SELECT user_id FROM platform_operators WHERE active ORDER BY created_at LIMIT 1",
    )
  ).rows[0]?.user_id;
  if (!actor) throw new Error("Run npm run setup:platform first.");
  const service = createTenantService(pool, { operator: async () => actor });
  const domain = process.env.TENANT_BASE_DOMAIN || "localhost";
  for (const school of schools) {
    if ((await pool.query("SELECT 1 FROM schools WHERE slug=$1", [school.slug])).rowCount) {
      console.log(`${school.slug}: already exists, skipped.`);
      continue;
    }
    await service.tenantCommand(null, {
      operationId: randomUUID(),
      action: "create",
      id: randomUUID(),
      version: 0,
      profile: {
        name: school.name,
        slug: school.slug,
        contactEmail: defaultLogin.email,
        contactPhone: "",
        ownerName: "",
        country: "Kenya",
        timezone: "Africa/Nairobi",
        currency: "KES",
        notes: "",
      },
      access: { password: "", planId: null, trialDays: 365 },
    });
    console.log(`${school.slug}: created at https://${school.slug}.${domain}`);
  }
  console.log(`Sign in with ${defaultLogin.email} to set each school up.`);
} catch (error) {
  console.error(error.code || error.message);
  process.exitCode = 1;
} finally {
  await pool?.end();
}

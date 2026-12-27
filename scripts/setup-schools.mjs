// Creates the first client institutions with fixed addresses, the same way Tenants in ADMIN does
// (owner login, trial plan, audit entry). Run once after setup:platform; schools that already
// exist are skipped. Each address must also be listed in REACT/wrangler.jsonc.
import { readSecret } from "../src/config.js";
import { createInterface } from "node:readline/promises";
import { randomUUID } from "node:crypto";
import { stdin, stdout } from "node:process";
import { existsSync } from "node:fs";
import { createPool, migrate } from "../src/database.js";
import { createTenantService } from "../src/tenants.js";
if (existsSync(".env")) process.loadEnvFile(".env");
if (!readSecret("DATABASE_URL"))
  throw new Error("Start npm run dev:db or configure .env first.");
if (!stdin.isTTY)
  throw new Error(
    "Run interactively in a terminal to enter passwords privately.",
  );
const schools = [
  { slug: "arobisca", name: "Arobisca" },
  { slug: "zoezi", name: "Zoezi" },
  { slug: "goldchild", name: "Goldchild" },
];
async function ask(question, fallback = "") {
  const rl = createInterface({ input: stdin, output: stdout });
  const answer = (
    await rl.question(fallback ? `${question} [${fallback}]: ` : `${question}: `)
  ).trim();
  rl.close();
  return answer || fallback;
}
function hidden(question) {
  return new Promise((resolve) => {
    let value = "";
    stdout.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const read = (chunk) => {
      for (const char of chunk) {
        if (char === "\u0003") {
          stdin.setRawMode(false);
          process.exit(130);
        }
        if (char === "\r" || char === "\n") {
          stdin.off("data", read);
          stdin.setRawMode(false);
          stdin.pause();
          stdout.write("\n");
          resolve(value);
          return;
        }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else if (char >= " ") value += char;
      }
    };
    stdin.on("data", read);
  });
}
let pool;
try {
  pool = createPool(readSecret("DATABASE_URL"));
  await migrate(pool);
  const operatorEmail = await ask("Your platform operator email");
  const actor = (
    await pool.query(
      "SELECT o.user_id FROM platform_operators o JOIN users u ON u.id=o.user_id WHERE u.email=$1 AND o.active",
      [operatorEmail.toLowerCase()],
    )
  ).rows[0]?.user_id;
  if (!actor) throw new Error("No active platform operator with that email. Run npm run setup:platform first.");
  const service = createTenantService(pool, { operator: async () => actor });
  const domain = process.env.TENANT_BASE_DOMAIN || "localhost";
  for (const school of schools) {
    if ((await pool.query("SELECT 1 FROM schools WHERE slug=$1", [school.slug])).rowCount) {
      console.log(`${school.slug}: already exists, skipped.`);
      continue;
    }
    console.log(`\n${school.slug}.${domain}`);
    const name = await ask("Institution name", school.name);
    const ownerName = await ask("Owner name");
    const contactEmail = (await ask("Owner email")).toLowerCase();
    const contactPhone = await ask("Owner phone (optional)");
    const trialDays = Number(await ask("Trial days", "365"));
    const password = await hidden(
      "Owner password (12+ characters; hidden; ignored if the email already has a login): ",
    );
    await service.tenantCommand(null, {
      operationId: randomUUID(),
      action: "create",
      id: randomUUID(),
      version: 0,
      profile: {
        name,
        slug: school.slug,
        contactEmail,
        contactPhone,
        ownerName,
        country: "Kenya",
        timezone: "Africa/Nairobi",
        currency: "KES",
        notes: "",
      },
      access: { password, planId: null, trialDays },
    });
    console.log(`Created. The owner signs in at https://${school.slug}.${domain} with ${contactEmail}.`);
  }
} catch (error) {
  console.error(error.code || error.message);
  process.exitCode = 1;
} finally {
  await pool?.end();
}

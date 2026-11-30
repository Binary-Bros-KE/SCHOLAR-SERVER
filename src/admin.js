import { createPool, migrate } from "./database.js";
import { createService } from "./service.js";
import { issueOwnerRecovery } from "./operator-recovery.js";

// Credentials are read from stdin so they never appear in process arguments.
const command = process.argv[2];
if (!["migrate", "provision", "recover-owner"].includes(command)) {
  console.error(
    "Usage: npm run admin -- <migrate|provision|recover-owner>",
  );
  process.exit(1);
}
let pool;
try {
  pool = createPool(process.env.DATABASE_URL);
  await migrate(pool);
  if (command === "provision" || command === "recover-owner") {
    let input = "";
    for await (const chunk of process.stdin) {
      input += chunk;
      if (Buffer.byteLength(input) > 32_768) throw new Error("Input too large");
    }
    console.log(
      JSON.stringify(
        command === "recover-owner"
          ? await issueOwnerRecovery(pool, JSON.parse(input))
          : await createService(pool).provision(JSON.parse(input)),
      ),
    );
  } else console.log("Scholar PostgreSQL migrations applied");
} catch (error) {
  console.error("Scholar administration failed", {
    code: error.code || "INVALID_CONFIGURATION_OR_INPUT",
  });
  process.exitCode = 1;
} finally {
  await pool?.end();
}

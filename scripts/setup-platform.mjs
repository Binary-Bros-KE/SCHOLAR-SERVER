import { readSecret } from "../src/config.js";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { existsSync } from "node:fs";
import { createPool, migrate } from "../src/database.js";
import {
  bootstrapPlatformOperator,
  revokePlatformOperator,
} from "../src/platform-bootstrap.js";
if (existsSync(".env")) process.loadEnvFile(".env");
if (!readSecret("DATABASE_URL"))
  throw new Error("Start npm run dev:db or configure .env first.");
const rl = createInterface({ input: stdin, output: stdout });
let pool;
try {
  const revoke = process.argv.includes("--revoke");
  const email = await rl.question("Platform operator email: ");
  const reason = await rl.question("Authorization / verification reason: ");
  const name = revoke ? "" : await rl.question("Operator name: ");
  rl.close();
  if (!revoke && !stdin.isTTY)
    throw new Error(
      "Run interactively in a terminal to enter your password privately.",
    );
  const password = revoke
    ? null
    : await new Promise((resolve) => {
        let value = "";
        stdout.write(
          "Operator existing or new password (12+ characters; hidden): ",
        );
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
  pool = createPool(readSecret("DATABASE_URL"));
  await migrate(pool);
  if (revoke) await revokePlatformOperator(pool, { email, reason });
  else await bootstrapPlatformOperator(pool, { email, name, password, reason });
  console.log(
    revoke
      ? "Platform operator revoked."
      : "Platform operator enabled. Open ADMIN and sign in to access the dashboard. No institution was created.",
  );
} catch (error) {
  console.error(
    error.code || "Platform setup failed; inspect configuration privately.",
  );
  process.exitCode = 1;
} finally {
  rl.close();
  await pool?.end();
}

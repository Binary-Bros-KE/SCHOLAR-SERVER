import { readSecret } from "../src/config.js";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { existsSync } from "node:fs";
import { createPool, migrate } from "../src/database.js";
import { createService } from "../src/service.js";
if (existsSync(".env")) process.loadEnvFile(".env");
if (!readSecret("DATABASE_URL"))
  throw new Error("Start npm run dev:db or configure .env first.");
const rl = createInterface({ input: stdin, output: stdout });
let pool;
try {
  const schoolName = await rl.question("Institution name: "),
    email = await rl.question("Owner email: "),
    name = await rl.question("Owner name: ");
  rl.close();
  if (!stdin.isTTY)
    throw new Error(
      "Run interactively in a terminal to enter your password privately.",
    );
  const password = await new Promise((resolve) => {
    let value = "";
    stdout.write("Owner password (12+ characters; hidden): ");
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
  const result = await createService(pool).provision({
    schoolName,
    email,
    name,
    password,
  });
  console.log(
    `Institution created: ${result.schoolId}. Sign in at http://localhost:5173 with your owner email and password.`,
  );
} finally {
  rl.close();
  await pool?.end();
}

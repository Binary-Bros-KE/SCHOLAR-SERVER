import { readSecret } from "../src/config.js";
import { createInterface } from "node:readline/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPool, migrate } from "../src/database.js";
import { resetOperatorMfa } from "../src/account-security.js";
import { loadAccountKey, unseal } from "../src/account-crypto.js";
if (existsSync(".env")) process.loadEnvFile(".env");
const pool = createPool(readSecret("DATABASE_URL"));
try {
  await migrate(pool);
  if (process.argv.includes("--reset-mfa")) {
    if (!process.stdin.isTTY)
      throw new Error("INTERACTIVE_OPERATOR_VERIFICATION_REQUIRED");
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      console.log(
        "Verify this operator through an independent trusted channel before resetting their authenticator. This ends all platform sessions for the account.",
      );
      const email = await rl.question("Verified operator email: "),
        reason = await rl.question("Verification and reset reason: ");
      await resetOperatorMfa(pool, { email, reason });
      console.log(
        "MFA reset recorded. The operator must sign in and enroll again.",
      );
    } finally {
      rl.close();
    }
  } else if (process.argv.includes("--read")) {
    const id = process.argv[process.argv.indexOf("--read") + 1];
    if (!/^[0-9a-f-]{36}$/i.test(id ?? ""))
      throw new Error("MESSAGE_ID_REQUIRED");
    const r = (
      await pool.query(
        "SELECT * FROM account_outbox WHERE id=$1 AND expires_at>now()",
        [id],
      )
    ).rows[0];
    if (!r) throw new Error("MESSAGE_UNAVAILABLE");
    const key = loadAccountKey(
      process.env.ACCOUNT_SECURITY_KEY_FILE ||
        fileURLToPath(new URL("../data/account-security.key", import.meta.url)),
      { production: true },
    );
    console.log(
      JSON.stringify(
        {
          recipient: r.recipient,
          kind: r.kind,
          expiresAt: r.expires_at,
          ...unseal(key, "outbox:" + id, r.payload_encrypted),
          delivery: "local-development-capture; no external email sent",
        },
        null,
        2,
      ),
    );
  } else {
    if (process.argv.includes("--purge"))
      await pool.query("DELETE FROM account_outbox WHERE expires_at<=now()");
    console.table(
      (
        await pool.query(
          "SELECT id,recipient,kind,created_at,expires_at FROM account_outbox ORDER BY created_at DESC LIMIT 20",
        )
      ).rows,
    );
    console.log(
      "Local capture only. Read one unexpired message privately with npm run mail:read -- MESSAGE_ID. Superseded or used tokens remain invalid.",
    );
  }
} catch (e) {
  console.error(
    [
      "MESSAGE_ID_REQUIRED",
      "MESSAGE_UNAVAILABLE",
      "INTERACTIVE_OPERATOR_VERIFICATION_REQUIRED",
    ].includes(e.message)
      ? e.message
      : e.code ||
          "Account security operation failed; inspect configuration privately.",
  );
  process.exitCode = 1;
} finally {
  await pool.end();
}

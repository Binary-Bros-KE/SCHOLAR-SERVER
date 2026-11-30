import { unseal } from "../src/account-crypto.js";
// Reads the newest queued account message token, as the recipient's mailbox would.
export async function outboxToken(pool, securityKey, recipient, kind) {
  const message = (
    await pool.query(
      "SELECT id,payload_encrypted FROM account_outbox WHERE recipient=$1 AND kind=$2 ORDER BY created_at DESC LIMIT 1",
      [recipient, kind],
    )
  ).rows[0];
  if (!message) throw new Error("No queued account message");
  return unseal(securityKey, "outbox:" + message.id, message.payload_encrypted)
    .token;
}

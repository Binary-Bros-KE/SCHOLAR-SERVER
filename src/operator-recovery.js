import { transaction } from "./database.js";
import * as validate from "./validation.js";
import { fail } from "./errors.js";
import { issueToken, hashToken } from "./security.js";

/** Local DB-operator recovery only. This function is never an unauthenticated API. */
export async function issueOwnerRecovery(pool, input) {
  validate.fields(input, ["schoolId", "email", "reason"]);
  const schoolId = validate.uuid(input.schoolId),
    email = validate.email(input.email),
    reason = validate.text(input.reason, 500);
  return transaction(pool, async (c) => {
    const owner = (
      await c.query(
        "SELECT u.id FROM users u JOIN memberships m ON m.user_id=u.id WHERE m.school_id=$1 AND u.email=$2 AND m.role='owner' AND m.active FOR UPDATE OF u",
        [schoolId, email],
      )
    ).rows[0];
    if (!owner) fail(404, "OWNER_NOT_FOUND");
    const recoveryToken = issueToken();
    await c.query(
      "UPDATE password_recovery SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL",
      [owner.id],
    );
    await c.query(
      "INSERT INTO password_recovery(token_hash,user_id) VALUES($1,$2)",
      [hashToken(recoveryToken), owner.id],
    );
    await c.query(
      "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,NULL,'access.operator-recovery-issued',$2,$3)",
      [schoolId, owner.id, { reason }],
    );
    return {
      recoveryToken,
      delivery: "operator-handoff",
      expiresInMinutes: 30,
    };
  });
}

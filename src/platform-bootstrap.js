import { randomUUID } from "node:crypto";
import { transaction } from "./database.js";
import { hashPassword, verifyPassword } from "./security.js";
import * as v from "./validation.js";
import { fail } from "./errors.js";

// Trusted database-operator entry point. Never mounted on an HTTP route.
export async function bootstrapPlatformOperator(pool, input) {
  v.fields(input, ["email", "name", "password", "reason"]);
  const email = v.email(input.email),
    name = v.text(input.name, 100),
    password = v.operatorPassword(input.password),
    reason = v.text(input.reason, 1000);
  return transaction(pool, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(739124,808)");
    let user = (
      await c.query(
        "SELECT id,password_hash FROM users WHERE email=$1 AND school_id IS NULL FOR UPDATE",
        [email],
      )
    ).rows[0];
    if (user) {
      if (!(await verifyPassword(password, user.password_hash)))
        fail(401, "INVALID_CREDENTIALS");
    } else {
      user = { id: randomUUID() };
      await c.query(
        "INSERT INTO users(id,email,name,password_hash) VALUES($1,$2,$3,$4)",
        [user.id, email, name, await hashPassword(password)],
      );
    }
    await c.query(
      "INSERT INTO platform_operators(user_id) VALUES($1) ON CONFLICT(user_id) DO UPDATE SET active=true",
      [user.id],
    );
    await c.query(
      "INSERT INTO platform_audit(actor_id,event,subject_id,reason) VALUES($1,'operator.granted',$1,$2)",
      [user.id, reason],
    );
    return { userId: user.id };
  });
}
export async function revokePlatformOperator(pool, input) {
  v.fields(input, ["email", "reason"]);
  const email = v.email(input.email),
    reason = v.text(input.reason, 1000);
  return transaction(pool, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(739124,808)");
    const target = (
      await c.query(
        "SELECT p.user_id FROM platform_operators p JOIN users u ON u.id=p.user_id WHERE u.email=$1 AND p.active FOR UPDATE OF p",
        [email],
      )
    ).rows[0];
    if (!target) fail(404, "NOT_FOUND");
    if (
      Number(
        (await c.query("SELECT count(*) FROM platform_operators WHERE active"))
          .rows[0].count,
      ) <= 1
    )
      fail(409, "LAST_PLATFORM_OPERATOR");
    await c.query(
      "UPDATE platform_operators SET active=false WHERE user_id=$1",
      [target.user_id],
    );
    await c.query(
      "INSERT INTO platform_audit(event,subject_id,reason) VALUES('operator.revoked',$1,$2)",
      [target.user_id, reason],
    );
  });
}

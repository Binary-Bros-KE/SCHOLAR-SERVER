import { randomBytes, randomUUID } from "node:crypto";
import { transaction } from "./database.js";
import { seal, unseal, base32, matchTotp } from "./account-crypto.js";
import { hashToken, issueToken } from "./security.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
export function accountDelivery(key) {
  return async (c, { recipient, kind, token, schoolId = null, expiresAt }) => {
    const id = randomUUID();
    await c.query(
      "INSERT INTO account_outbox(id,recipient,kind,school_id,payload_encrypted,expires_at) VALUES($1,$2,$3,$4,$5,$6)",
      [
        id,
        recipient,
        kind,
        schoolId,
        seal(key, "outbox:" + id, { token }),
        expiresAt,
      ],
    );
    return id;
  };
}
export function createAccountSecurity(pool, { session, securityKey, deliver }) {
  async function preauth(c, token) {
    const user = await session(c, token);
    const browser = await one(
      c,
      "SELECT * FROM browser_sessions WHERE token_hash=$1 AND audience='platform' FOR UPDATE",
      [hashToken(token)],
    );
    if (!browser) fail(401, "UNAUTHORIZED");
    if (
      !(await one(
        c,
        "SELECT 1 FROM platform_operators WHERE user_id=$1 AND active FOR SHARE",
        [user.user_id],
      ))
    )
      fail(403, "PLATFORM_FORBIDDEN");
    if (
      !browser.mfa_verified_at &&
      Date.now() - Date.parse(browser.created_at) > 600000
    )
      fail(401, "MFA_CHALLENGE_EXPIRED");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,814))", [
      user.user_id,
    ]);
    return { user, browser };
  }
  const audit = (c, id, event) =>
    c.query(
      "INSERT INTO platform_audit(actor_id,event,subject_id,reason) VALUES($1,$2,$1,$3)",
      [id, event, "Operator account security verification"],
    );
  return {
    async platformMfaState(token) {
      return transaction(pool, async (c) => {
        const { user, browser } = await preauth(c, token);
        const m = await one(
          c,
          "SELECT enrolled_at FROM platform_mfa WHERE user_id=$1",
          [user.user_id],
        );
        return {
          enrolled: !!m?.enrolled_at,
          verified: !!browser.mfa_verified_at,
        };
      });
    },
    async platformMfaBegin(token) {
      return transaction(pool, async (c) => {
        const { user } = await preauth(c, token);
        const old = await one(
          c,
          "SELECT * FROM platform_mfa WHERE user_id=$1",
          [user.user_id],
        );
        if (old?.enrolled_at) fail(409, "MFA_ALREADY_ENROLLED");
        if (old && Date.parse(old.setup_expires_at) > Date.now()) {
          const secret = unseal(
            securityKey,
            "mfa:" + user.user_id,
            old.secret_encrypted,
          );
          return {
            secret,
            uri:
              "otpauth://totp/" +
              encodeURIComponent("School Desk:" + user.email) +
              "?secret=" +
              secret +
              "&issuer=School%20Desk&algorithm=SHA1&digits=6&period=30",
          };
        }
        const secret = base32(randomBytes(20));
        await c.query(
          "INSERT INTO platform_mfa(user_id,secret_encrypted,setup_expires_at) VALUES($1,$2,now()+interval '10 minutes') ON CONFLICT(user_id) DO UPDATE SET secret_encrypted=$2,setup_expires_at=now()+interval '10 minutes',last_step=-1",
          [user.user_id, seal(securityKey, "mfa:" + user.user_id, secret)],
        );
        await audit(c, user.user_id, "operator.mfa-setup");
        return {
          secret,
          uri:
            "otpauth://totp/" +
            encodeURIComponent("School Desk:" + user.email) +
            "?secret=" +
            secret +
            "&issuer=School%20Desk&algorithm=SHA1&digits=6&period=30",
        };
      });
    },
    async platformMfaVerify(token, input) {
      v.fields(input, ["code"]);
      if (typeof input.code !== "string" || input.code.length > 64)
        fail(400, "INVALID_INPUT");
      input = { code: input.code.trim().toLowerCase() };
      const result = await transaction(pool, async (c) => {
        const { user, browser } = await preauth(c, token);
        if (browser.mfa_verified_at) return { verified: true };
        const m = await one(
          c,
          "SELECT * FROM platform_mfa WHERE user_id=$1 FOR UPDATE",
          [user.user_id],
        );
        if (!m) fail(409, "MFA_SETUP_REQUIRED");
        if (m.locked_until && Date.parse(m.locked_until) > Date.now())
          return { error: "MFA_LOCKED" };
        if (!m.enrolled_at && Date.parse(m.setup_expires_at) <= Date.now())
          fail(409, "MFA_SETUP_EXPIRED");
        const secret = unseal(
          securityKey,
          "mfa:" + user.user_id,
          m.secret_encrypted,
        );
        const step = matchTotp(secret, input.code, m.last_step);
        let recovery = false;
        if (step === null && m.enrolled_at)
          recovery = !!(await one(
            c,
            "UPDATE platform_mfa_recovery SET consumed_at=now() WHERE user_id=$1 AND code_hash=$2 AND consumed_at IS NULL RETURNING code_hash",
            [user.user_id, hashToken(input.code)],
          ));
        if (step === null && !recovery) {
          await c.query(
            "UPDATE platform_mfa SET failures=CASE WHEN locked_until<=now() THEN 1 ELSE failures+1 END,locked_until=CASE WHEN (CASE WHEN locked_until<=now() THEN 1 ELSE failures+1 END)>=5 THEN now()+interval '15 minutes' ELSE NULL END WHERE user_id=$1",
            [user.user_id],
          );
          await audit(c, user.user_id, "operator.mfa-failed");
          return { error: "MFA_INVALID" };
        }
        let recoveryCodes;
        if (!m.enrolled_at) {
          recoveryCodes = Array.from({ length: 10 }, () =>
            randomBytes(16).toString("hex"),
          );
          for (const code of recoveryCodes)
            await c.query(
              "INSERT INTO platform_mfa_recovery(user_id,code_hash) VALUES($1,$2)",
              [user.user_id, hashToken(code)],
            );
        }
        await c.query(
          "UPDATE platform_mfa SET enrolled_at=COALESCE(enrolled_at,now()),last_step=COALESCE($2,last_step),failures=0,locked_until=NULL WHERE user_id=$1",
          [user.user_id, step],
        );
        await c.query(
          "UPDATE browser_sessions SET mfa_verified_at=now() WHERE token_hash=$1",
          [hashToken(token)],
        );
        await audit(
          c,
          user.user_id,
          recovery
            ? "operator.mfa-recovery-used"
            : m.enrolled_at
              ? "operator.mfa-verified"
              : "operator.mfa-enrolled",
        );
        return { verified: true, ...(recoveryCodes ? { recoveryCodes } : {}) };
      });
      if (result.error)
        fail(result.error === "MFA_LOCKED" ? 429 : 400, result.error);
      return result;
    },
    // Scoped like sign-in: the school whose address it came from, operators on the control panel,
    // otherwise only an email that belongs to a single school account.
    async requestAccountRecovery(input, scope = {}) {
      v.fields(input, ["email"]);
      const email = v.email(input.email);
      await transaction(pool, async (c) => {
        const found = (
          await c.query(
            scope.platform
              ? "SELECT id FROM users WHERE email=$1 AND school_id IS NULL"
              : scope.schoolId
                ? "SELECT id FROM users WHERE email=$1 AND school_id=$2"
                : "SELECT id FROM users WHERE email=$1 AND school_id IS NOT NULL LIMIT 2",
            scope.schoolId && !scope.platform ? [email, scope.schoolId] : [email],
          )
        ).rows;
        if (found.length !== 1) return;
        const user = found[0];
        await c.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,815))",
          [user.id],
        );
        const limit = await one(
          c,
          "SELECT 1 FROM account_delivery_limits WHERE user_id=$1 AND requested_at>now()-interval '1 minute'",
          [user.id],
        );
        if (limit) return;
        await c.query(
          "INSERT INTO account_delivery_limits(user_id,requested_at) VALUES($1,now()) ON CONFLICT(user_id) DO UPDATE SET requested_at=now()",
          [user.id],
        );
        const token = issueToken();
        await c.query(
          "UPDATE password_recovery SET consumed_at=now() WHERE user_id=$1 AND consumed_at IS NULL",
          [user.id],
        );
        await c.query(
          "INSERT INTO password_recovery(token_hash,user_id) VALUES($1,$2)",
          [hashToken(token), user.id],
        );
        await deliver(c, {
          recipient: email,
          kind: "password-recovery",
          token,
          expiresAt: new Date(Date.now() + 30 * 60000),
        });
      });
      return {
        accepted: true,
        message:
          "If this account exists, recovery instructions have been queued for delivery.",
      };
    },
  };
}
export async function resetOperatorMfa(pool, { email, reason }) {
  email = v.email(email);
  reason = v.text(reason, 1000);
  return transaction(pool, async (c) => {
    const u = await one(
      c,
      "SELECT u.id FROM users u JOIN platform_operators p ON p.user_id=u.id WHERE u.email=$1 AND u.school_id IS NULL AND p.active FOR SHARE OF p",
      [email],
    );
    if (!u) fail(404, "NOT_FOUND");
    // Revoke sessions first: matches the session -> per-user lock order used by MFA requests.
    await c.query(
      "UPDATE sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE user_id=$1 AND token_hash IN(SELECT token_hash FROM browser_sessions WHERE audience='platform')",
      [u.id],
    );
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,814))", [
      u.id,
    ]);
    await c.query("DELETE FROM platform_mfa_recovery WHERE user_id=$1", [u.id]);
    await c.query("DELETE FROM platform_mfa WHERE user_id=$1", [u.id]);
    await c.query(
      "INSERT INTO platform_audit(event,subject_id,reason) VALUES('operator.mfa-reset',$1,$2)",
      [u.id, reason],
    );
  });
}

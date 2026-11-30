import { randomUUID, createHash } from "node:crypto";
import { transaction } from "./database.js";
import {
  hashPassword,
  verifyPassword,
  issueToken,
  hashToken,
} from "./security.js";
import { seedSchoolSync } from "./sync.js";
import { canonicalAcademic } from "./domain/academics.js";
import * as v from "./validation.js";
import { fail } from "./errors.js";
import {
  subscriptionActions,
  subscriptionFields,
  subscriptionCommand,
  subscriptionStatusSql,
} from "./subscriptions.js";
import {
  billingActions,
  billingFields,
  billingCommand,
  billingCatalog,
} from "./platform-billing.js";
import { createMonitoringService } from "./platform-monitoring.js";
import { createTenantService } from "./tenants.js";
export function createPlatformService(pool, { session, deliver }) {
  const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
  async function operator(c, token) {
    const user = await session(c, token);
    if (
      !(await one(
        c,
        "SELECT 1 FROM browser_sessions WHERE token_hash=$1 AND audience='platform'",
        [hashToken(token)],
      ))
    )
      fail(401, "UNAUTHORIZED");
    if (
      !(await one(
        c,
        "SELECT user_id FROM platform_operators WHERE user_id=$1 AND active FOR SHARE",
        [user.user_id],
      ))
    )
      fail(403, "PLATFORM_FORBIDDEN");
    return user.user_id;
  }
  async function audit(c, actor, event, id, reason) {
    await c.query(
      "INSERT INTO platform_audit(actor_id,event,subject_id,reason) VALUES($1,$2,$3,$4)",
      [actor, event, id, reason],
    );
  }
  return {
    ...createMonitoringService(pool, { operator }),
    ...createTenantService(pool, { operator }),
    platformAccess(token) {
      return transaction(pool, async (c) => {
        const user = await session(c, token);
        return !!(await one(
          c,
          "SELECT 1 FROM platform_operators WHERE user_id=$1 AND active",
          [user.user_id],
        ));
      });
    },
    platformCatalog(token, { section = "institutions", after = null } = {}) {
      return transaction(pool, async (c) => {
        await operator(c, token);
        if (
          ![
            "institutions",
            "onboardings",
            "audit",
            "plans",
            "subscriptions",
            "invoices",
            "payments",
            "licences",
          ].includes(section)
        )
          fail(400, "INVALID_INPUT");
        if (section === "audit") {
          if (
            after !== null &&
            !(
              typeof after === "string" &&
              /^(0|[1-9][0-9]{0,18})$/.test(after) &&
              BigInt(after) <= 9223372036854775807n
            )
          )
            fail(400, "INVALID_INPUT");
          const rows = (
            await c.query(
              "SELECT sequence::text,actor_id,event,subject_id,reason,created_at FROM platform_audit WHERE sequence>$1::bigint ORDER BY platform_audit.sequence LIMIT 101",
              [after ?? "0"],
            )
          ).rows;
          return {
            section,
            rows: rows.slice(0, 100),
            next: rows.length > 100 ? rows[99].sequence : null,
          };
        }
        if (after !== null) v.uuid(after);
        if (["invoices", "payments", "licences"].includes(section))
          return billingCatalog(c, section, after);
        if (section === "plans" || section === "subscriptions") {
          const rows = (
            await c.query(
              section === "plans"
                ? "SELECT * FROM platform_plans WHERE ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT 101"
                : `SELECT s.id,s.name,p.plan_id,p.plan_name,p.price_minor,p.currency,p.interval_months,p.starts_at,p.ends_at,p.grace_days,COALESCE(p.version,0) AS version,s.created_at,
                ${subscriptionStatusSql} AS status
                FROM schools s LEFT JOIN platform_subscriptions p ON p.school_id=s.id
                WHERE ($1::uuid IS NULL OR s.id>$1) ORDER BY s.id LIMIT 101`,
              [after],
            )
          ).rows;
          return {
            section,
            rows: rows.slice(0, 100),
            next: rows.length > 100 ? rows[99].id : null,
          };
        }
        const rows =
          section === "institutions"
            ? (
                await c.query(
                  "SELECT id,name,status,lifecycle_version AS version,created_at FROM schools WHERE ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT 101",
                  [after],
                )
              ).rows
            : (
                await c.query(
                  "SELECT id,school_id,school_name,owner_email,version,status,expires_at,created_at FROM platform_onboardings WHERE ($1::uuid IS NULL OR id>$1) ORDER BY id LIMIT 101",
                  [after],
                )
              ).rows;
        return {
          section,
          rows: rows.slice(0, 100),
          next: rows.length > 100 ? rows[99].id : null,
        };
      });
    },
    platformCommand(token, input) {
      v.fields(input, ["operationId", "subjectId", "action", "input"]);
      v.uuid(input.operationId);
      v.uuid(input.subjectId);
      if (
        ![
          "onboarding.create",
          "onboarding.reissue",
          "onboarding.revoke",
          "institution.suspend",
          "institution.resume",
          ...subscriptionActions,
          ...billingActions,
        ].includes(input.action)
      )
        fail(400, "INVALID_INPUT");
      const fields = billingActions.includes(input.action)
        ? billingFields(input.action)
        : subscriptionActions.includes(input.action)
          ? subscriptionFields(input.action)
          : input.action === "onboarding.create"
            ? ["schoolName", "ownerEmail", "verified", "reason"]
            : ["version", "reason"];
      v.fields(input.input, fields);
      const reason = v.text(input.input.reason, 1000);
      const hash = createHash("sha256")
        .update(JSON.stringify(canonicalAcademic(input)))
        .digest("hex");
      return transaction(pool, async (c) => {
        const actor = await operator(c, token);
        // Serializes platform receipts and cross-tenant lifecycle decisions; no student data is read.
        await c.query("SELECT pg_advisory_xact_lock(739124,809)");
        const old = await one(
          c,
          "SELECT * FROM platform_commands WHERE operation_id=$1",
          [input.operationId],
        );
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== hash)
            fail(409, "OPERATION_MISMATCH");
          return { ...old.response, replayed: true };
        }
        let result = { id: input.subjectId },
          secret,
          licenceSecret;
        if (billingActions.includes(input.action)) {
          const change = await billingCommand(
            c,
            input.action,
            input.subjectId,
            input.input,
            actor,
          );
          result = change.result;
          licenceSecret = change.secret;
        } else if (subscriptionActions.includes(input.action)) {
          result = await subscriptionCommand(
            c,
            input.action,
            input.subjectId,
            input.input,
          );
        } else if (input.action === "onboarding.create") {
          if (input.input.verified !== true)
            fail(400, "OWNER_VERIFICATION_REQUIRED");
          const name = v.text(input.input.schoolName),
            email = v.email(input.input.ownerEmail);
          if (
            await one(
              c,
              "SELECT 1 FROM platform_onboardings WHERE owner_email=$1 AND lower(school_name)=lower($2) AND status='pending'",
              [email, name],
            )
          )
            fail(409, "ONBOARDING_EXISTS");
          const schoolId = randomUUID();
          secret = issueToken();
          await c.query(
            "INSERT INTO platform_onboardings(id,school_id,school_name,owner_email,token_hash,expires_at,created_by) VALUES($1,$2,$3,$4,$5,now()+interval '24 hours',$6)",
            [input.subjectId, schoolId, name, email, hashToken(secret), actor],
          );
          await deliver(c, {
            recipient: email,
            kind: "owner-activation",
            token: secret,
            expiresAt: new Date(Date.now() + 86400000),
          });
          result = { ...result, schoolId, version: 1 };
        } else if (input.action.startsWith("onboarding.")) {
          const r = await one(
            c,
            "SELECT * FROM platform_onboardings WHERE id=$1 FOR UPDATE",
            [input.subjectId],
          );
          if (!r) fail(404, "NOT_FOUND");
          if (
            !Number.isInteger(input.input.version) ||
            r.version !== input.input.version ||
            r.status !== "pending"
          )
            fail(409, "STALE_VERSION");
          if (input.action === "onboarding.reissue") {
            secret = issueToken();
            await c.query(
              "UPDATE platform_onboardings SET token_hash=$2,expires_at=now()+interval '24 hours',version=version+1,created_by=$3 WHERE id=$1",
              [r.id, hashToken(secret), actor],
            );
            await deliver(c, {
              recipient: r.owner_email,
              kind: "owner-activation",
              token: secret,
              expiresAt: new Date(Date.now() + 86400000),
            });
          } else
            await c.query(
              "UPDATE platform_onboardings SET status='revoked',revoked_at=now(),version=version+1 WHERE id=$1",
              [r.id],
            );
          result = { ...result, version: r.version + 1 };
        } else {
          await c.query(
            "SELECT pg_advisory_xact_lock(hashtextextended($1,808))",
            [input.subjectId],
          );
          const r = await one(
            c,
            "SELECT status,lifecycle_version FROM schools WHERE id=$1 FOR UPDATE",
            [input.subjectId],
          );
          if (!r) fail(404, "NOT_FOUND");
          const status =
            input.action === "institution.suspend" ? "suspended" : "active";
          if (
            !Number.isInteger(input.input.version) ||
            r.lifecycle_version !== input.input.version ||
            r.status === status
          )
            fail(409, "STALE_VERSION");
          await c.query(
            "UPDATE schools SET status=$2,lifecycle_version=lifecycle_version+1 WHERE id=$1",
            [input.subjectId, status],
          );
          if (status === "suspended")
            await c.query(
              "UPDATE school_sessions SET revoked_at=COALESCE(revoked_at,now()) WHERE school_id=$1",
              [input.subjectId],
            );
          result = { ...result, version: r.lifecycle_version + 1, status };
        }
        await audit(c, actor, input.action, input.subjectId, reason);
        await c.query(
          "INSERT INTO platform_commands(operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4)",
          [input.operationId, actor, hash, result],
        );
        return {
          ...result,
          ...(licenceSecret
            ? { licenceKey: licenceSecret, delivery: "operator-handoff" }
            : {}),
          ...(secret
            ? { activationToken: secret, delivery: "operator-handoff" }
            : {}),
        };
      });
    },
    activateOwner(input) {
      v.fields(input, ["activationToken", "name", "password"]);
      v.token(input.activationToken);
      const name = v.text(input.name, 100),
        password = v.password(input.password);
      return transaction(pool, async (c) => {
        // Same order as operator commands: active issuer, platform command lock, invitation.
        const found = await one(
          c,
          "SELECT created_by FROM platform_onboardings WHERE token_hash=$1",
          [hashToken(input.activationToken)],
        );
        if (!found) fail(409, "INVITATION_UNAVAILABLE");
        if (
          !(await one(
            c,
            "SELECT 1 FROM platform_operators WHERE user_id=$1 AND active FOR SHARE",
            [found.created_by],
          ))
        )
          fail(409, "INVITATION_UNAVAILABLE");
        await c.query("SELECT pg_advisory_xact_lock(739124,809)");
        const r = await one(
          c,
          "SELECT * FROM platform_onboardings WHERE token_hash=$1 AND status='pending' AND expires_at>now() FOR UPDATE",
          [hashToken(input.activationToken)],
        );
        if (!r || r.created_by !== found.created_by)
          fail(409, "INVITATION_UNAVAILABLE");
        let user = await one(
          c,
          "SELECT id,password_hash FROM users WHERE email=$1 FOR UPDATE",
          [r.owner_email],
        );
        if (user) {
          if (!(await verifyPassword(password, user.password_hash)))
            fail(401, "INVALID_CREDENTIALS");
        } else {
          user = { id: randomUUID() };
          await c.query(
            "INSERT INTO users(id,email,name,password_hash) VALUES($1,$2,$3,$4)",
            [user.id, r.owner_email, name, await hashPassword(password)],
          );
        }
        await c.query(
          "INSERT INTO schools(id,name,subscription_required) VALUES($1,$2,true)",
          [r.school_id, r.school_name],
        );
        await seedSchoolSync(c, r.school_id, r.school_name);
        await c.query(
          "INSERT INTO memberships(school_id,user_id,role,legacy_access) VALUES($1,$2,'owner',false)",
          [r.school_id, user.id],
        );
        await c.query(
          "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids) VALUES($1,$2,'admin','super_admin','{}')",
          [r.school_id, user.id],
        );
        await c.query(
          "UPDATE platform_onboardings SET status='activated',activated_at=now(),version=version+1 WHERE id=$1",
          [r.id],
        );
        await audit(
          c,
          user.id,
          "owner.activated",
          r.school_id,
          "Single-use owner handoff and account password verified",
        );
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id) VALUES($1,$2,'school.owner-activated',$1)",
          [r.school_id, user.id],
        );
        return { schoolId: r.school_id };
      });
    },
  };
}

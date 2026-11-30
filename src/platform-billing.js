import { createHash } from "node:crypto";
import * as v from "./validation.js";
import { fail } from "./errors.js";
import { issueToken, hashToken } from "./security.js";
import { transaction } from "./database.js";
import { canonicalAcademic } from "./domain/academics.js";

export const billingActions = [
  "invoice.issue",
  "invoice.void",
  "payment.record",
  "payment.reverse",
  "licence.issue",
  "licence.revoke",
];
export function billingFields(action) {
  return {
    "invoice.issue": [
      "schoolId",
      "planId",
      "startsAt",
      "endsAt",
      "graceDays",
      "subscriptionVersion",
      "reason",
    ],
    "invoice.void": ["reason"],
    "payment.record": [
      "invoiceId",
      "amountMinor",
      "method",
      "reference",
      "receivedAt",
      "reason",
    ],
    "payment.reverse": ["reason"],
    "licence.issue": ["invoiceId", "reason"],
    "licence.revoke": ["reason"],
  }[action];
}
const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
function integer(n, min, max) {
  if (!Number.isSafeInteger(n) || n < min || n > max)
    fail(400, "INVALID_INPUT");
  return n;
}
function date(value) {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    fail(400, "INVALID_INPUT");
  return value;
}
export const invoiceSelect = `SELECT i.*,s.name AS school_name,
  (SELECT COALESCE(sum(p.amount_minor),0)::text FROM platform_payments p WHERE p.invoice_id=i.id AND NOT EXISTS(SELECT 1 FROM platform_payment_reversals r WHERE r.payment_id=p.id)) AS paid_minor,
  EXISTS(SELECT 1 FROM platform_invoice_voids v WHERE v.invoice_id=i.id) AS voided,
  EXISTS(SELECT 1 FROM platform_licences l WHERE l.invoice_id=i.id AND l.redeemed_at IS NOT NULL) AS licence_redeemed
  FROM platform_invoices i JOIN schools s ON s.id=i.school_id`;
async function invoice(c, id) {
  v.uuid(id);
  const r = await one(c, invoiceSelect + " WHERE i.id=$1", [id]);
  if (!r) fail(404, "NOT_FOUND");
  if (r.voided) fail(409, "INVOICE_VOIDED");
  return r;
}
export async function billingCatalog(c, section, after) {
  const sql = {
    invoices:
      invoiceSelect +
      " WHERE ($1::uuid IS NULL OR i.id>$1) ORDER BY i.id LIMIT 101",
    payments: `SELECT p.*,i.school_id,s.name AS school_name,i.currency,r.created_at AS reversed_at,r.reason AS reversal_reason
      FROM platform_payments p JOIN platform_invoices i ON i.id=p.invoice_id JOIN schools s ON s.id=i.school_id
      LEFT JOIN platform_payment_reversals r ON r.payment_id=p.id WHERE ($1::uuid IS NULL OR p.id>$1) ORDER BY p.id LIMIT 101`,
    licences: `SELECT l.id,l.invoice_id,i.school_id,s.name AS school_name,i.plan_name,l.expires_at,l.created_at,l.redeemed_at,l.revoked_at,
      CASE WHEN l.redeemed_at IS NOT NULL THEN 'redeemed' WHEN l.revoked_at IS NOT NULL THEN 'revoked' WHEN l.expires_at<=now() THEN 'expired' ELSE 'pending' END AS status
      FROM platform_licences l JOIN platform_invoices i ON i.id=l.invoice_id JOIN schools s ON s.id=i.school_id
      WHERE ($1::uuid IS NULL OR l.id>$1) ORDER BY l.id LIMIT 101`,
  }[section];
  const rows = (await c.query(sql, [after])).rows;
  return {
    section,
    rows: rows.slice(0, 100),
    next: rows.length > 100 ? rows[99].id : null,
  };
}
export async function billingCommand(c, action, id, input, actor) {
  const reason = v.text(input.reason, 1000);
  if (action === "invoice.issue") {
    v.uuid(input.schoolId);
    v.uuid(input.planId);
    integer(input.graceDays, 0, 30);
    integer(input.subscriptionVersion, 0, 2147483646);
    date(input.startsAt);
    date(input.endsAt);
    if (input.endsAt <= input.startsAt) fail(400, "INVALID_INPUT");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,808))", [
      input.schoolId,
    ]);
    if (!(await one(c, "SELECT id FROM schools WHERE id=$1", [input.schoolId])))
      fail(404, "NOT_FOUND");
    const current = await one(
      c,
      "SELECT version FROM platform_subscriptions WHERE school_id=$1",
      [input.schoolId],
    );
    if ((current?.version ?? 0) !== input.subscriptionVersion)
      fail(409, "STALE_VERSION");
    const plan = await one(
      c,
      "SELECT * FROM platform_plans WHERE id=$1 AND active FOR SHARE",
      [input.planId],
    );
    if (!plan) fail(409, "PLAN_UNAVAILABLE");
    if (await one(c, "SELECT 1 FROM platform_invoices WHERE id=$1", [id]))
      fail(409, "CONFLICT");
    await c.query(
      `INSERT INTO platform_invoices(id,school_id,plan_id,plan_version,plan_name,amount_minor,currency,interval_months,starts_at,ends_at,grace_days,subscription_version,actor_id,reason)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        id,
        input.schoolId,
        plan.id,
        plan.version,
        plan.name,
        plan.price_minor,
        plan.currency,
        plan.interval_months,
        input.startsAt,
        input.endsAt,
        input.graceDays,
        input.subscriptionVersion,
        actor,
        reason,
      ],
    );
  } else if (action === "payment.record") {
    const i = await invoice(c, input.invoiceId);
    integer(input.amountMinor, 1, 999999999999);
    date(input.receivedAt);
    if (Date.parse(input.receivedAt) > Date.now()) fail(400, "INVALID_INPUT");
    if (!["bank", "mobile_money", "cash", "other"].includes(input.method))
      fail(400, "INVALID_INPUT");
    const reference = v.text(input.reference, 200).toUpperCase();
    if (
      BigInt(input.amountMinor) >
      BigInt(i.amount_minor) - BigInt(i.paid_minor)
    )
      fail(409, "PAYMENT_EXCEEDS_BALANCE");
    if (
      await one(
        c,
        "SELECT 1 FROM platform_payments WHERE method=$1 AND reference=$2",
        [input.method, reference],
      )
    )
      fail(409, "PAYMENT_REFERENCE_EXISTS");
    if (await one(c, "SELECT 1 FROM platform_payments WHERE id=$1", [id]))
      fail(409, "CONFLICT");
    await c.query(
      "INSERT INTO platform_payments(id,invoice_id,amount_minor,method,reference,received_at,actor_id,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      [
        id,
        i.id,
        input.amountMinor,
        input.method,
        reference,
        input.receivedAt,
        actor,
        reason,
      ],
    );
  } else if (action === "payment.reverse") {
    const p = await one(c, "SELECT * FROM platform_payments WHERE id=$1", [id]);
    if (!p) fail(404, "NOT_FOUND");
    if (
      await one(
        c,
        "SELECT 1 FROM platform_payment_reversals WHERE payment_id=$1",
        [id],
      )
    )
      fail(409, "PAYMENT_ALREADY_REVERSED");
    await c.query(
      "INSERT INTO platform_payment_reversals(payment_id,actor_id,reason) VALUES($1,$2,$3)",
      [id, actor, reason],
    );
    // Pending licences must be reissued after a payment correction. Already redeemed coverage is an explicit operator decision.
    await c.query(
      "UPDATE platform_licences SET revoked_at=now() WHERE invoice_id=$1 AND redeemed_at IS NULL AND revoked_at IS NULL",
      [p.invoice_id],
    );
  } else if (action === "invoice.void") {
    const i = await invoice(c, id);
    if (
      BigInt(i.paid_minor) !== 0n ||
      (await one(
        c,
        "SELECT 1 FROM platform_licences WHERE invoice_id=$1 AND redeemed_at IS NOT NULL",
        [id],
      ))
    )
      fail(409, "INVOICE_IN_USE");
    await c.query(
      "INSERT INTO platform_invoice_voids(invoice_id,actor_id,reason) VALUES($1,$2,$3)",
      [id, actor, reason],
    );
    await c.query(
      "UPDATE platform_licences SET revoked_at=now() WHERE invoice_id=$1 AND revoked_at IS NULL AND redeemed_at IS NULL",
      [id],
    );
  } else if (action === "licence.issue") {
    const i = await invoice(c, input.invoiceId);
    if (BigInt(i.paid_minor) !== BigInt(i.amount_minor))
      fail(409, "INVOICE_UNPAID");
    const current = await one(
      c,
      "SELECT version FROM platform_subscriptions WHERE school_id=$1",
      [i.school_id],
    );
    if ((current?.version ?? 0) !== i.subscription_version)
      fail(409, "LICENCE_STALE_COVERAGE");
    if (Date.parse(i.ends_at) <= Date.now()) fail(409, "LICENCE_UNAVAILABLE");
    if (
      await one(
        c,
        "SELECT 1 FROM platform_licences WHERE invoice_id=$1 AND redeemed_at IS NOT NULL",
        [i.id],
      )
    )
      fail(409, "LICENCE_UNAVAILABLE");
    // Reissue invalidates any previous pending key; only its hash is retained.
    await c.query(
      "UPDATE platform_licences SET revoked_at=now() WHERE invoice_id=$1 AND revoked_at IS NULL AND redeemed_at IS NULL",
      [i.id],
    );
    const secret = issueToken();
    if (await one(c, "SELECT 1 FROM platform_licences WHERE id=$1", [id]))
      fail(409, "CONFLICT");
    await c.query(
      "INSERT INTO platform_licences(id,invoice_id,token_hash,expires_at,actor_id,reason) VALUES($1,$2,$3,LEAST(now()+interval '7 days',$4::timestamptz),$5,$6)",
      [id, i.id, hashToken(secret), i.ends_at, actor, reason],
    );
    return { result: { id }, secret };
  } else if (action === "licence.revoke") {
    const r = await c.query(
      "UPDATE platform_licences SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL AND redeemed_at IS NULL RETURNING id",
      [id],
    );
    if (!r.rowCount) fail(409, "LICENCE_UNAVAILABLE");
  }
  return { result: { id } };
}

export function createLicenceService(pool, { session }) {
  return {
    redeemLicence(token, input) {
      v.fields(input, ["operationId", "schoolId", "licenceKey"]);
      v.uuid(input.operationId);
      v.uuid(input.schoolId);
      if (
        typeof input.licenceKey !== "string" ||
        !/^[A-Za-z0-9_-]{43}$/.test(input.licenceKey)
      )
        fail(409, "LICENCE_UNAVAILABLE");
      const requestHash = createHash("sha256")
        .update(
          JSON.stringify(
            canonicalAcademic({ action: "licence.redeem", ...input }),
          ),
        )
        .digest("hex");
      return transaction(pool, async (c) => {
        const user = await session(c, token);
        if (
          !(await one(
            c,
            "SELECT 1 FROM browser_sessions WHERE token_hash=$1 AND audience='tenant'",
            [hashToken(token)],
          ))
        )
          fail(401, "UNAUTHORIZED");
        await c.query("SELECT pg_advisory_xact_lock(739124,809)");
        await c.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,808))",
          [input.schoolId],
        );
        const m = await one(
          c,
          `SELECT s.status,m.role FROM memberships m JOIN schools s ON s.id=m.school_id WHERE m.school_id=$1 AND m.user_id=$2 AND m.active FOR SHARE OF m`,
          [input.schoolId, user.user_id],
        );
        if (!m || m.role !== "owner") fail(403, "FORBIDDEN");
        if (m.status !== "active") fail(423, "TENANT_SUSPENDED");
        if (
          await one(
            c,
            "SELECT 1 FROM school_sessions WHERE school_id=$1 AND session_id=$2 AND revoked_at IS NOT NULL",
            [input.schoolId, user.session_id],
          )
        )
          fail(401, "SCHOOL_SESSION_REVOKED");
        const old = await one(
          c,
          "SELECT * FROM platform_commands WHERE operation_id=$1",
          [input.operationId],
        );
        if (old) {
          if (old.actor_id !== user.user_id || old.request_hash !== requestHash)
            fail(409, "OPERATION_MISMATCH");
          return { ...old.response, replayed: true };
        }
        const licence = await one(
          c,
          `SELECT l.* FROM platform_licences l JOIN platform_invoices i ON i.id=l.invoice_id WHERE l.token_hash=$1 AND i.school_id=$2 AND l.revoked_at IS NULL AND l.redeemed_at IS NULL AND l.expires_at>clock_timestamp() FOR UPDATE OF l`,
          [hashToken(input.licenceKey), input.schoolId],
        );
        if (!licence) fail(409, "LICENCE_UNAVAILABLE");
        const i = await invoice(c, licence.invoice_id);
        if (BigInt(i.paid_minor) !== BigInt(i.amount_minor))
          fail(409, "INVOICE_UNPAID");
        const current = await one(
          c,
          "SELECT version FROM platform_subscriptions WHERE school_id=$1 FOR UPDATE",
          [input.schoolId],
        );
        if ((current?.version ?? 0) !== i.subscription_version)
          fail(409, "LICENCE_STALE_COVERAGE");
        if (Date.parse(i.ends_at) <= Date.now())
          fail(409, "LICENCE_UNAVAILABLE");
        await c.query(
          `INSERT INTO platform_subscriptions(school_id,plan_id,plan_version,plan_name,price_minor,currency,interval_months,status,starts_at,ends_at,grace_days)
        VALUES($1,$2,$3,$4,$5,$6,$7,'active',$8,$9,$10) ON CONFLICT(school_id) DO UPDATE SET plan_id=$2,plan_version=$3,plan_name=$4,price_minor=$5,currency=$6,interval_months=$7,status='active',starts_at=$8,ends_at=$9,grace_days=$10,version=platform_subscriptions.version+1`,
          [
            input.schoolId,
            i.plan_id,
            i.plan_version,
            i.plan_name,
            i.amount_minor,
            i.currency,
            i.interval_months,
            i.starts_at,
            i.ends_at,
            i.grace_days,
          ],
        );
        await c.query(
          "UPDATE schools SET subscription_required=true WHERE id=$1",
          [input.schoolId],
        );
        await c.query(
          "UPDATE platform_licences SET redeemed_at=now(),redeemed_by=$2 WHERE id=$1",
          [licence.id, user.user_id],
        );
        await c.query(
          "INSERT INTO platform_audit(actor_id,event,subject_id,reason) VALUES($1,'licence.redeemed',$2,$3)",
          [
            user.user_id,
            licence.id,
            "Institution owner redeemed settled invoice " + i.id,
          ],
        );
        const result = {
          schoolId: input.schoolId,
          version: (current?.version ?? 0) + 1,
        };
        await c.query(
          "INSERT INTO platform_commands(operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4)",
          [input.operationId, user.user_id, requestHash, result],
        );
        return result;
      });
    },
  };
}

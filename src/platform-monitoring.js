import { transaction } from "./database.js";
import * as v from "./validation.js";
import { fail } from "./errors.js";
import { invoiceSelect } from "./platform-billing.js";
import { subscriptionStatusSql } from "./subscriptions.js";

const tenantSelect = `SELECT s.id,s.name,s.status,s.lifecycle_version AS version,s.subscription_required,s.created_at,
  p.plan_name,p.ends_at,${subscriptionStatusSql} AS subscription_status
  FROM schools s LEFT JOIN platform_subscriptions p ON p.school_id=s.id`;
const moneySql = `WITH payment_totals AS (
  SELECT p.invoice_id,sum(p.amount_minor) AS recorded_minor,
    COALESCE(sum(p.amount_minor) FILTER(WHERE r.payment_id IS NOT NULL),0) AS reversed_minor
  FROM platform_payments p JOIN platform_invoices i ON i.id=p.invoice_id
  LEFT JOIN platform_payment_reversals r ON r.payment_id=p.id
  WHERE ($1::uuid IS NULL OR i.school_id=$1) GROUP BY p.invoice_id
), invoice_balances AS (
  SELECT i.id,i.currency,i.amount_minor,
    v.invoice_id IS NOT NULL AS voided,
    COALESCE(p.recorded_minor,0) AS recorded_minor,COALESCE(p.reversed_minor,0) AS reversed_minor
  FROM platform_invoices i LEFT JOIN platform_invoice_voids v ON v.invoice_id=i.id
  LEFT JOIN payment_totals p ON p.invoice_id=i.id WHERE ($1::uuid IS NULL OR i.school_id=$1)
) SELECT currency,
  COALESCE(sum(amount_minor) FILTER(WHERE NOT voided),0)::text AS invoiced_minor,
  sum(recorded_minor)::text AS recorded_minor,sum(reversed_minor)::text AS reversed_minor,
  sum(recorded_minor-reversed_minor)::text AS net_recorded_minor,
  COALESCE(sum(amount_minor-recorded_minor+reversed_minor) FILTER(WHERE NOT voided),0)::text AS outstanding_minor
  FROM invoice_balances GROUP BY currency ORDER BY currency`;
const subjects = `SELECT id FROM schools WHERE id=$1
  UNION SELECT id FROM platform_onboardings WHERE school_id=$1
  UNION SELECT id FROM platform_invoices WHERE school_id=$1
  UNION SELECT p.id FROM platform_payments p JOIN platform_invoices i ON i.id=p.invoice_id WHERE i.school_id=$1
  UNION SELECT l.id FROM platform_licences l JOIN platform_invoices i ON i.id=l.invoice_id WHERE i.school_id=$1`;
const sections = ["onboardings", "invoices", "payments", "licences", "audit"];
function cursor(value, audit = false) {
  if (value === null) return;
  if (!audit) return v.uuid(value);
  if (
    typeof value !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test(value) ||
    BigInt(value) > 9223372036854775807n
  )
    fail(400, "INVALID_INPUT");
}
export function createMonitoringService(pool, { operator }) {
  const read = (work) =>
    transaction(pool, async (c) => {
      await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await operator(c, work.token);
      return work.run(c);
    });
  const asOf = async (c) =>
    (await c.query("SELECT now() AS value")).rows[0].value;
  return {
    platformSummary(token) {
      return read({
        token,
        run: async (c) => {
          const lifecycle = (
            await c.query(
              "SELECT status,count(*)::text AS count FROM schools GROUP BY status ORDER BY status",
            )
          ).rows;
          const subscriptions = (
            await c.query(
              `SELECT subscription_status AS status,count(*)::text AS count FROM (${tenantSelect}) t GROUP BY subscription_status ORDER BY subscription_status`,
            )
          ).rows;
          const onboarding = (
            await c.query(
              `SELECT CASE WHEN status='pending' AND expires_at<=now() THEN 'expired' ELSE status END AS status,count(*)::text AS count FROM platform_onboardings GROUP BY 1 ORDER BY 1`,
            )
          ).rows;
          const attention = (
            await c.query(`SELECT
        (SELECT count(*)::text FROM schools s JOIN platform_subscriptions p ON p.school_id=s.id WHERE s.status='active' AND p.status<>'cancelled' AND p.starts_at<=now() AND p.ends_at>now() AND p.ends_at<=now()+interval '7 days') AS expiring_seven_days,
        (SELECT count(*)::text FROM platform_licences WHERE revoked_at IS NULL AND redeemed_at IS NULL AND expires_at>now()) AS pending_keys`)
          ).rows[0];
          const recent = (
            await c.query(
              "SELECT sequence::text,actor_id,event,subject_id,reason,created_at FROM platform_audit ORDER BY platform_audit.sequence DESC LIMIT 20",
            )
          ).rows;
          return {
            asOf: await asOf(c),
            lifecycle,
            subscriptions,
            onboarding,
            attention,
            money: (await c.query(moneySql, [null])).rows,
            recent,
          };
        },
      });
    },
    platformTenants(
      token,
      { search = "", status = "all", subscription = "all", after = null } = {},
    ) {
      if (typeof search !== "string" || search.length > 200)
        fail(400, "INVALID_INPUT");
      if (
        !["all", "active", "suspended"].includes(status) ||
        ![
          "all",
          "required",
          "unassigned",
          "scheduled",
          "trial",
          "active",
          "grace",
          "expired",
          "cancelled",
        ].includes(subscription)
      )
        fail(400, "INVALID_INPUT");
      cursor(after);
      return read({
        token,
        run: async (c) => {
          const filter = `FROM (${tenantSelect}) t WHERE ($1='' OR strpos(lower(t.name),lower($1))>0 OR t.id::text=lower($1)) AND ($2='all' OR t.status=$2) AND ($3='all' OR t.subscription_status=$3)`;
          const args = [search.trim(), status, subscription];
          const total = (
            await c.query("SELECT count(*)::text AS value " + filter, args)
          ).rows[0].value;
          const rows = (
            await c.query(
              "SELECT t.* " +
                filter +
                " AND ($4::uuid IS NULL OR t.id>$4) ORDER BY t.id LIMIT 101",
              [...args, after],
            )
          ).rows;
          return {
            asOf: await asOf(c),
            total,
            rows: rows.slice(0, 100),
            next: rows.length > 100 ? rows[99].id : null,
          };
        },
      });
    },
    platformTenant(token, { schoolId, section = "audit", after = null }) {
      v.uuid(schoolId);
      if (!sections.includes(section)) fail(400, "INVALID_INPUT");
      cursor(after, section === "audit");
      return read({
        token,
        run: async (c) => {
          const tenant = (
            await c.query(tenantSelect + " WHERE s.id=$1", [schoolId])
          ).rows[0];
          if (!tenant) fail(404, "NOT_FOUND");
          const subscription =
            (
              await c.query(
                "SELECT plan_id,plan_version,plan_name,price_minor,currency,interval_months,status,starts_at,ends_at,grace_days,version FROM platform_subscriptions WHERE school_id=$1",
                [schoolId],
              )
            ).rows[0] ?? null;
          const owners = (
            await c.query(
              "SELECT u.id,u.name,u.email FROM memberships m JOIN users u ON u.id=m.user_id WHERE m.school_id=$1 AND m.role='owner' AND m.active ORDER BY u.id LIMIT 11",
              [schoolId],
            )
          ).rows;
          const sql = {
            audit: `SELECT sequence::text,actor_id,event,subject_id,reason,created_at FROM platform_audit WHERE subject_id IN (${subjects}) AND ($2::bigint IS NULL OR sequence<$2) ORDER BY platform_audit.sequence DESC LIMIT 101`,
            onboardings: `SELECT id,school_id,school_name,owner_email,version,CASE WHEN status='pending' AND expires_at<=now() THEN 'expired' ELSE status END AS status,expires_at,created_at FROM platform_onboardings WHERE school_id=$1 AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 101`,
            invoices:
              invoiceSelect +
              " WHERE i.school_id=$1 AND ($2::uuid IS NULL OR i.id>$2) ORDER BY i.id LIMIT 101",
            payments: `SELECT p.id,p.invoice_id,p.amount_minor,p.method,p.reference,p.received_at,p.created_at,i.currency,s.name AS school_name,r.created_at AS reversed_at,r.reason AS reversal_reason FROM platform_payments p JOIN platform_invoices i ON i.id=p.invoice_id JOIN schools s ON s.id=i.school_id LEFT JOIN platform_payment_reversals r ON r.payment_id=p.id WHERE i.school_id=$1 AND ($2::uuid IS NULL OR p.id>$2) ORDER BY p.id LIMIT 101`,
            licences: `SELECT l.id,l.invoice_id,i.plan_name,s.name AS school_name,l.expires_at,l.created_at,l.redeemed_at,l.revoked_at,CASE WHEN l.redeemed_at IS NOT NULL THEN 'redeemed' WHEN l.revoked_at IS NOT NULL THEN 'revoked' WHEN l.expires_at<=now() THEN 'expired' ELSE 'pending' END AS status FROM platform_licences l JOIN platform_invoices i ON i.id=l.invoice_id JOIN schools s ON s.id=i.school_id WHERE i.school_id=$1 AND ($2::uuid IS NULL OR l.id>$2) ORDER BY l.id LIMIT 101`,
          }[section];
          const rows = (await c.query(sql, [schoolId, after])).rows;
          return {
            asOf: await asOf(c),
            tenant,
            subscription,
            owners: owners.slice(0, 10),
            ownersTruncated: owners.length > 10,
            money: (await c.query(moneySql, [schoolId])).rows,
            section,
            rows: rows.slice(0, 100),
            next:
              rows.length > 100
                ? section === "audit"
                  ? rows[99].sequence
                  : rows[99].id
                : null,
          };
        },
      });
    },
  };
}

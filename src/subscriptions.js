import * as v from "./validation.js";
import { fail } from "./errors.js";

// SQL aliases s=schools and p=platform_subscriptions. Shared by operator catalogs and monitoring.
export const subscriptionStatusSql = `CASE WHEN p.school_id IS NULL THEN CASE WHEN s.subscription_required THEN 'required' ELSE 'unassigned' END
  WHEN p.status='cancelled' THEN 'cancelled' WHEN now()<p.starts_at THEN 'scheduled'
  WHEN now()<p.ends_at THEN p.status WHEN now()<p.ends_at+p.grace_days*interval '1 day' THEN 'grace' ELSE 'expired' END`;

export const subscriptionActions = [
  "plan.create",
  "plan.update",
  "subscription.assign",
  "subscription.renew",
  "subscription.cancel",
];
export function subscriptionFields(action) {
  if (action.startsWith("plan."))
    return [
      "name",
      "priceMinor",
      "currency",
      "intervalMonths",
      "active",
      "version",
      "reason",
    ];
  if (action === "subscription.cancel") return ["version", "reason"];
  return [
    "planId",
    "status",
    "startsAt",
    "endsAt",
    "graceDays",
    "version",
    "reason",
  ];
}
export async function subscriptionCommand(c, action, id, input) {
  const integer = (n, min, max) => {
    if (!Number.isSafeInteger(n) || n < min || n > max)
      fail(400, "INVALID_INPUT");
    return n;
  };
  integer(input.version, 0, 2147483646);
  if (action.startsWith("plan.")) {
    const name = v.text(input.name);
    integer(input.priceMinor, 0, 999999999999);
    if (
      typeof input.currency !== "string" ||
      !/^[A-Z]{3}$/.test(input.currency) ||
      ![1, 3, 6, 12].includes(input.intervalMonths) ||
      typeof input.active !== "boolean"
    )
      fail(400, "INVALID_INPUT");
    if (action === "plan.create") {
      if (input.version !== 0) fail(409, "STALE_VERSION");
      const r = await c.query(
        "INSERT INTO platform_plans(id,name,price_minor,currency,interval_months,active) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING version",
        [
          id,
          name,
          input.priceMinor,
          input.currency,
          input.intervalMonths,
          input.active,
        ],
      );
      if (!r.rowCount) fail(409, "STALE_VERSION");
      return { id, version: 1 };
    }
    const r = await c.query(
      "UPDATE platform_plans SET name=$2,price_minor=$3,currency=$4,interval_months=$5,active=$6,version=version+1 WHERE id=$1 AND version=$7 RETURNING version",
      [
        id,
        name,
        input.priceMinor,
        input.currency,
        input.intervalMonths,
        input.active,
        input.version,
      ],
    );
    if (!r.rowCount) fail(409, "STALE_VERSION");
    return { id, version: r.rows[0].version };
  }
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,808))", [id]);
  if (
    !(await c.query("SELECT id FROM schools WHERE id=$1 FOR UPDATE", [id]))
      .rowCount
  )
    fail(404, "NOT_FOUND");
  const old = (
    await c.query(
      "SELECT * FROM platform_subscriptions WHERE school_id=$1 FOR UPDATE",
      [id],
    )
  ).rows[0];
  if ((old?.version ?? 0) !== input.version) fail(409, "STALE_VERSION");
  if (action === "subscription.cancel") {
    if (!old || old.status === "cancelled") fail(409, "STALE_VERSION");
    await c.query(
      "UPDATE platform_subscriptions SET status='cancelled',version=version+1 WHERE school_id=$1",
      [id],
    );
    return { id, version: old.version + 1 };
  }
  if (
    (action === "subscription.assign" && old) ||
    (action === "subscription.renew" && !old)
  )
    fail(409, "STALE_VERSION");
  v.uuid(input.planId);
  integer(input.graceDays, 0, 30);
  const date = (value) => {
    if (
      typeof value !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString() !== value
    )
      fail(400, "INVALID_INPUT");
    return value;
  };
  date(input.startsAt);
  date(input.endsAt);
  if (
    !["trial", "active"].includes(input.status) ||
    input.endsAt <= input.startsAt
  )
    fail(400, "INVALID_INPUT");
  const plan = (
    await c.query(
      "SELECT * FROM platform_plans WHERE id=$1 AND active FOR SHARE",
      [input.planId],
    )
  ).rows[0];
  if (!plan) fail(409, "PLAN_UNAVAILABLE");
  await c.query(
    `INSERT INTO platform_subscriptions(school_id,plan_id,plan_version,plan_name,price_minor,currency,interval_months,status,starts_at,ends_at,grace_days)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT(school_id) DO UPDATE SET plan_id=$2,plan_version=$3,plan_name=$4,price_minor=$5,currency=$6,interval_months=$7,status=$8,starts_at=$9,ends_at=$10,grace_days=$11,version=platform_subscriptions.version+1`,
    [
      id,
      plan.id,
      plan.version,
      plan.name,
      plan.price_minor,
      plan.currency,
      plan.interval_months,
      input.status,
      input.startsAt,
      input.endsAt,
      input.graceDays,
    ],
  );
  await c.query("UPDATE schools SET subscription_required=true WHERE id=$1", [
    id,
  ]);
  return { id, version: (old?.version ?? 0) + 1 };
}

export async function requireSubscription(c, schoolId) {
  const result = await c.query(
    `SELECT s.subscription_required,
    p.school_id IS NOT NULL AND p.status <> 'cancelled' AND clock_timestamp()>=p.starts_at
    AND clock_timestamp()<p.ends_at + p.grace_days * interval '1 day' AS allowed
    FROM schools s LEFT JOIN platform_subscriptions p ON p.school_id=s.id WHERE s.id=$1`,
    [schoolId],
  );
  if (result.rows[0]?.subscription_required && !result.rows[0].allowed)
    fail(423, "SUBSCRIPTION_REQUIRED");
}

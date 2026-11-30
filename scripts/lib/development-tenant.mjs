import { randomUUID } from "node:crypto";
import { transaction } from "../../src/database.js";
import {
  hashPassword,
  verifyPassword,
  hashToken,
  issueToken,
} from "../../src/security.js";
import { tenantSlug } from "../../src/tenants.js";
import { seedSchoolSync } from "../../src/sync.js";
import { billingCommand } from "../../src/platform-billing.js";
import { createService } from "../../src/service.js";
import * as v from "../../src/validation.js";

export function assertDevelopmentDatabase(databaseUrl, nodeEnv) {
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error("LOCAL_DATABASE_REQUIRED");
  }
  if (
    nodeEnv === "production" ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  )
    throw new Error("LOCAL_DEVELOPMENT_ONLY");
}
export function newDevelopmentTenant() {
  return {
    SCHOLAR_DEV_TENANT_ID: randomUUID(),
    SCHOLAR_DEV_TENANT_NAME: "Scholar Development College",
    SCHOLAR_DEV_TENANT_SLUG: "scholar-dev",
    SCHOLAR_DEV_OWNER_ID: randomUUID(),
    SCHOLAR_DEV_OWNER_NAME: "Development Admin",
    SCHOLAR_DEV_OWNER_EMAIL: "owner@scholar.local",
    SCHOLAR_DEV_OWNER_PASSWORD: issueToken(),
    SCHOLAR_DEV_PLAN_ID: randomUUID(),
    SCHOLAR_DEV_INVOICE_ID: randomUUID(),
    SCHOLAR_DEV_LICENCE_ID: randomUUID(),
    SCHOLAR_DEV_LICENCE_KEY: issueToken(),
    SCHOLAR_DEV_REDEMPTION_ID: randomUUID(),
    SCHOLAR_DEV_STARTS_AT: new Date(Date.now() - 60000).toISOString(),
    SCHOLAR_DEV_ENDS_AT: new Date(Date.now() + 90 * 86400000).toISOString(),
  };
}
export async function setupDevelopmentTenant(
  pool,
  config,
  { nodeEnv = process.env.NODE_ENV } = {},
) {
  assertDevelopmentDatabase(pool.options.connectionString, nodeEnv);
  const get = (k) => config["SCHOLAR_DEV_" + k];
  for (const k of [
    "TENANT_ID",
    "OWNER_ID",
    "PLAN_ID",
    "INVOICE_ID",
    "LICENCE_ID",
    "REDEMPTION_ID",
  ])
    v.uuid(get(k));
  tenantSlug(get("TENANT_SLUG"));
  v.email(get("OWNER_EMAIL"));
  v.password(get("OWNER_PASSWORD"));
  v.text(get("TENANT_NAME"));
  v.text(get("OWNER_NAME"), 100);
  v.token(get("LICENCE_KEY"));
  if (
    !Number.isFinite(Date.parse(get("ENDS_AT"))) ||
    Date.parse(get("ENDS_AT")) <= Date.now()
  )
    throw new Error("DEV_COVERAGE_EXPIRED");
  const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
  await transaction(pool, async (c) => {
    await c.query("SELECT pg_advisory_xact_lock(739124,809)");
    const owner = await one(
      c,
      "SELECT id,email,password_hash FROM users WHERE id=$1 OR email=$2",
      [get("OWNER_ID"), get("OWNER_EMAIL")],
    );
    if (owner) {
      if (
        owner.id !== get("OWNER_ID") ||
        owner.email !== get("OWNER_EMAIL") ||
        !(await verifyPassword(get("OWNER_PASSWORD"), owner.password_hash))
      )
        throw new Error("DEV_OWNER_CONFIG_MISMATCH");
    } else
      await c.query(
        "INSERT INTO users(id,email,name,password_hash) VALUES($1,$2,$3,$4)",
        [
          get("OWNER_ID"),
          get("OWNER_EMAIL"),
          get("OWNER_NAME"),
          await hashPassword(get("OWNER_PASSWORD")),
        ],
      );
    const tenant = await one(
      c,
      "SELECT id,slug FROM schools WHERE id=$1 OR slug=$2",
      [get("TENANT_ID"), get("TENANT_SLUG")],
    );
    if (tenant) {
      if (
        tenant.id !== get("TENANT_ID") ||
        tenant.slug !== get("TENANT_SLUG") ||
        !(await one(
          c,
          "SELECT 1 FROM platform_audit WHERE subject_id=$1 AND actor_id=$2 AND event='dev.tenant.created'",
          [get("TENANT_ID"), get("OWNER_ID")],
        ))
      )
        throw new Error("DEV_TENANT_CONFIG_MISMATCH");
    } else {
      await c.query(
        "INSERT INTO schools(id,name,slug,contact_email,owner_name,subscription_required) VALUES($1,$2,$3,$4,$5,true)",
        [
          get("TENANT_ID"),
          get("TENANT_NAME"),
          get("TENANT_SLUG"),
          get("OWNER_EMAIL"),
          get("OWNER_NAME"),
        ],
      );
      await seedSchoolSync(c, get("TENANT_ID"), get("TENANT_NAME"));
      await c.query(
        "INSERT INTO memberships(school_id,user_id,role,legacy_access) VALUES($1,$2,'owner',false)",
        [get("TENANT_ID"), get("OWNER_ID")],
      );
      await c.query(
        "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids) VALUES($1,$2,'admin','super_admin','{}')",
        [get("TENANT_ID"), get("OWNER_ID")],
      );
      await c.query(
        "INSERT INTO platform_audit(actor_id,event,subject_id,reason) VALUES($1,'dev.tenant.created',$2,'Explicit local development setup; no external payment or delivery')",
        [get("OWNER_ID"), get("TENANT_ID")],
      );
    }
    if (
      !(await one(c, "SELECT 1 FROM platform_plans WHERE id=$1", [
        get("PLAN_ID"),
      ]))
    ) {
      await c.query(
        "INSERT INTO platform_plans(id,name,price_minor,currency,interval_months,active) VALUES($1,'Local development licence',0,'KES',3,true)",
        [get("PLAN_ID")],
      );
    }
    const invoice = await one(
      c,
      "SELECT school_id,plan_id FROM platform_invoices WHERE id=$1",
      [get("INVOICE_ID")],
    );
    if (invoice) {
      if (
        invoice.school_id !== get("TENANT_ID") ||
        invoice.plan_id !== get("PLAN_ID")
      )
        throw new Error("DEV_LICENCE_CONFIG_MISMATCH");
    } else {
      const subscription = await one(
        c,
        "SELECT version FROM platform_subscriptions WHERE school_id=$1",
        [get("TENANT_ID")],
      );
      await billingCommand(
        c,
        "invoice.issue",
        get("INVOICE_ID"),
        {
          schoolId: get("TENANT_ID"),
          planId: get("PLAN_ID"),
          startsAt: get("STARTS_AT"),
          endsAt: get("ENDS_AT"),
          graceDays: 0,
          subscriptionVersion: subscription?.version ?? 0,
          reason: "Zero-value local development coverage; no payment collected",
        },
        get("OWNER_ID"),
      );
    }
    const licence = await one(
      c,
      "SELECT invoice_id,token_hash FROM platform_licences WHERE id=$1",
      [get("LICENCE_ID")],
    );
    if (licence) {
      if (
        licence.invoice_id !== get("INVOICE_ID") ||
        licence.token_hash !== hashToken(get("LICENCE_KEY"))
      )
        throw new Error("DEV_LICENCE_CONFIG_MISMATCH");
    } else {
      // The local key is generated and saved before this transaction. The DB retains only its hash,
      // with the same invoice binding and seven-day redemption window as normal issued keys.
      await c.query(
        "INSERT INTO platform_licences(id,invoice_id,token_hash,expires_at,actor_id,reason) VALUES($1,$2,$3,LEAST(now()+interval '7 days',$4::timestamptz),$5,'Explicit local development licence')",
        [
          get("LICENCE_ID"),
          get("INVOICE_ID"),
          hashToken(get("LICENCE_KEY")),
          get("ENDS_AT"),
          get("OWNER_ID"),
        ],
      );
      await c.query(
        "INSERT INTO platform_audit(actor_id,event,subject_id,reason) VALUES($1,'dev.licence.issued',$2,'Local licence hash saved; no external payment')",
        [get("OWNER_ID"), get("LICENCE_ID")],
      );
    }
  });
  // Use the real owner/browser-session redemption logic rather than skipping subscription checks.
  const service = createService(pool),
    auth = await service.login({
      email: get("OWNER_EMAIL"),
      password: get("OWNER_PASSWORD"),
    });
  try {
    await service.openBrowserSession(auth.accessToken, "tenant");
    await service.redeemLicence(auth.accessToken, {
      operationId: get("REDEMPTION_ID"),
      schoolId: get("TENANT_ID"),
      licenceKey: get("LICENCE_KEY"),
    });
  } finally {
    await service.logout(auth.accessToken);
  }
  return {
    schoolId: get("TENANT_ID"),
    slug: get("TENANT_SLUG"),
    email: get("OWNER_EMAIL"),
    endsAt: get("ENDS_AT"),
  };
}

import { randomUUID, createHash } from "node:crypto";
import { transaction } from "./database.js";
import { hashPassword } from "./security.js";
import { seedSchoolSync } from "./sync.js";
import { canonicalAcademic } from "./domain/academics.js";
import { subscriptionCommand, subscriptionStatusSql } from "./subscriptions.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { appearanceRecord } from "./domain/appearance.js";
export const reservedSlugs = new Set([
  "www",
  "api",
  "admin",
  "dashboard",
  "mail",
  "support",
  "help",
  "app",
  "auth",
  "login",
  "static",
  "assets",
  "cdn",
  "status",
  "localhost",
  "scholar",
  "schooldesk",
  "school-desk",
  "tanz",
  // Names already used on the domain by other services, e.g. TENANT_RESERVED_SLUGS=server,hcc
  ...String(process.env.TENANT_RESERVED_SLUGS ?? "")
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean),
]);
// The login every new institution starts with; the operator signs in with it to set the school up.
export const defaultLogin = {
  email: (process.env.TENANT_DEFAULT_LOGIN_EMAIL || "systeminit@gmail.com")
    .trim()
    .toLowerCase(),
  password: process.env.TENANT_DEFAULT_LOGIN_PASSWORD || "000000",
  name: "System Init",
};
export function tenantSlug(value) {
  if (
    typeof value !== "string" ||
    !/^[a-z][a-z0-9-]{1,61}[a-z0-9]$/.test(value) ||
    reservedSlugs.has(value)
  )
    fail(400, "INVALID_TENANT_SLUG");
  return value;
}
function profile(input) {
  const name = v.text(input.name, 200),
    contactEmail = v.email(input.contactEmail),
    ownerName =
      typeof input.ownerName === "string" &&
      input.ownerName.trim().length <= 100
        ? input.ownerName.trim()
        : fail(400, "INVALID_INPUT");
  const optional = (x, max) =>
    typeof x === "string" && x.trim().length <= max
      ? x.trim()
      : fail(400, "INVALID_INPUT");
  const timezone = v.text(input.timezone, 80);
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
  } catch {
    fail(400, "INVALID_TIMEZONE");
  }
  if (!/^[A-Z]{3}$/.test(input.currency ?? "")) fail(400, "INVALID_INPUT");
  return {
    name,
    contactEmail,
    ownerName,
    contactPhone: optional(input.contactPhone, 40),
    country: v.text(input.country, 80),
    timezone,
    currency: input.currency,
    notes: optional(input.notes, 2000),
  };
}
const select = `SELECT s.id,s.name,s.slug,s.contact_email,s.contact_phone,s.owner_name,s.country,s.timezone,s.currency,s.notes,s.profile_version,s.status,s.lifecycle_version,s.created_at,p.plan_name,p.plan_id,p.ends_at,${subscriptionStatusSql} AS billing_status FROM schools s LEFT JOIN platform_subscriptions p ON p.school_id=s.id`;
export function createTenantService(pool, { operator }) {
  return {
    tenantResolve(slug) {
      tenantSlug(slug);
      return transaction(pool, async (c) => {
        const r = (
          await c.query(
            "SELECT id,name,slug,status FROM schools WHERE slug=$1",
            [slug],
          )
        ).rows[0];
        if (!r) fail(404, "TENANT_NOT_FOUND");
        if (r.status !== "active") fail(423, "TENANT_SUSPENDED");
        return { ...r, appearance: await appearanceRecord(c, r.id) };
      });
    },
    tenants(token, query = {}) {
      return transaction(pool, async (c) => {
        await operator(c, token);
        const search = String(query.search ?? "").trim();
        if (search.length > 200) fail(400, "INVALID_INPUT");
        const after = query.after ? v.uuid(query.after) : null;
        const rows = (
          await c.query(
            select +
              " WHERE ($1::uuid IS NULL OR s.id>$1) AND ($2='' OR position(lower($2) IN lower(concat_ws(' ',s.name,s.slug,s.contact_email)))>0) ORDER BY s.id LIMIT 51",
            [after, search],
          )
        ).rows;
        return {
          rows: rows.slice(0, 50),
          next: rows.length > 50 ? rows[49].id : null,
        };
      });
    },
    tenantDetail(token, id) {
      v.uuid(id);
      return transaction(pool, async (c) => {
        await operator(c, token);
        const row = (await c.query(select + " WHERE s.id=$1", [id])).rows[0];
        if (!row) fail(404, "NOT_FOUND");
        return {
          ...row,
          licence_key: (
            await c.query(
              "SELECT licence_key FROM tenant_licences WHERE school_id=$1",
              [id],
            )
          ).rows[0]?.licence_key,
        };
      });
    },
    tenantCommand(token, input) {
      v.fields(input, [
        "operationId",
        "action",
        "id",
        "version",
        "profile",
        "access",
      ]);
      v.uuid(input.operationId);
      v.uuid(input.id);
      if (
        !["create", "update"].includes(input.action) ||
        !Number.isSafeInteger(input.version) ||
        input.version < 0
      )
        fail(400, "INVALID_INPUT");
      const fields = [
        "name",
        "contactEmail",
        "contactPhone",
        "ownerName",
        "country",
        "timezone",
        "currency",
        "notes",
      ];
      v.fields(
        input.profile,
        input.action === "create" ? [...fields, "slug"] : fields,
      );
      const p = profile(input.profile),
        slug =
          input.action === "create" ? tenantSlug(input.profile.slug) : null;
      if (input.action === "create") {
        v.fields(input.access, ["password", "planId", "trialDays"]);
        if (input.access.planId !== null) v.uuid(input.access.planId);
        if (
          !Number.isSafeInteger(input.access.trialDays) ||
          input.access.trialDays < 1 ||
          input.access.trialDays > 365
        )
          fail(400, "INVALID_INPUT");
        if (input.access.password !== "") v.password(input.access.password);
      } else if (input.access !== null) fail(400, "INVALID_INPUT");
      const requestHash = createHash("sha256")
        .update(JSON.stringify(canonicalAcademic(input)))
        .digest("hex");
      return transaction(pool, async (c) => {
        const actor = await operator(c, token);
        await c.query("SELECT pg_advisory_xact_lock(739124,809)");
        const receipt = (
          await c.query("SELECT * FROM tenant_commands WHERE operation_id=$1", [
            input.operationId,
          ])
        ).rows[0];
        if (receipt) {
          if (
            receipt.actor_id !== actor ||
            receipt.request_hash !== requestHash
          )
            fail(409, "OPERATION_MISMATCH");
          return { ...receipt.response, replayed: true };
        }
        let result;
        if (input.action === "create") {
          if (input.version !== 0) fail(409, "STALE_VERSION");
          if (
            (await c.query("SELECT 1 FROM schools WHERE slug=$1", [slug]))
              .rowCount
          )
            fail(409, "TENANT_SLUG_TAKEN");
          let planId = input.access.planId;
          if (!planId) {
            const trial = (
              await c.query(
                "SELECT id FROM platform_plans WHERE name='Trial' AND active AND currency=$1 AND price_minor=0 ORDER BY id LIMIT 1 FOR SHARE",
                [p.currency],
              )
            ).rows[0];
            planId = trial?.id ?? randomUUID();
            if (!trial) {
              await c.query(
                "INSERT INTO platform_plans(id,name,price_minor,currency,interval_months,active) VALUES($1,'Trial',0,$2,1,true)",
                [planId, p.currency],
              );
              await c.query(
                "INSERT INTO platform_audit(actor_id,event,subject_id,reason) VALUES($1,'plan.create',$2,'Created free trial plan for tenant setup')",
                [actor, planId],
              );
            }
          }
          const plan = (
            await c.query(
              "SELECT currency FROM platform_plans WHERE id=$1 AND active FOR SHARE",
              [planId],
            )
          ).rows[0];
          if (!plan || plan.currency !== p.currency)
            fail(409, "PLAN_CURRENCY_MISMATCH");
          // Every institution is owned by the shared setup login; its password is never reset here.
          let user = (
            await c.query("SELECT id FROM users WHERE email=$1", [
              defaultLogin.email,
            ])
          ).rows[0];
          if (!user) {
            user = { id: randomUUID() };
            await c.query(
              "INSERT INTO users(id,email,name,password_hash) VALUES($1,$2,$3,$4)",
              [
                user.id,
                defaultLogin.email,
                defaultLogin.name,
                await hashPassword(defaultLogin.password),
              ],
            );
          }
          // The contact gets a login of their own only when one exists or a password is given.
          let contact =
            p.contactEmail === defaultLogin.email
              ? null
              : (
                  await c.query("SELECT id FROM users WHERE email=$1", [
                    p.contactEmail,
                  ])
                ).rows[0];
          if (
            !contact &&
            input.access.password &&
            p.contactEmail !== defaultLogin.email
          ) {
            contact = { id: randomUUID() };
            await c.query(
              "INSERT INTO users(id,email,name,password_hash) VALUES($1,$2,$3,$4)",
              [
                contact.id,
                p.contactEmail,
                p.ownerName || (p.name + " Admin").slice(0, 100),
                await hashPassword(input.access.password),
              ],
            );
          }
          await c.query(
            "INSERT INTO schools(id,name,slug,contact_email,contact_phone,owner_name,country,timezone,currency,notes,subscription_required) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true)",
            [
              input.id,
              p.name,
              slug,
              p.contactEmail,
              p.contactPhone,
              p.ownerName,
              p.country,
              p.timezone,
              p.currency,
              p.notes,
            ],
          );
          await seedSchoolSync(c, input.id, p.name);
          await c.query(
            "INSERT INTO memberships(school_id,user_id,role,legacy_access) VALUES($1,$2,'owner',false)",
            [input.id, user.id],
          );
          await c.query(
            "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids) VALUES($1,$2,'admin','super_admin','{}')",
            [input.id, user.id],
          );
          if (contact) {
            await c.query(
              "INSERT INTO memberships(school_id,user_id,role,legacy_access) VALUES($1,$2,'staff',false)",
              [input.id, contact.id],
            );
            await c.query(
              "INSERT INTO workspace_assignments(school_id,user_id,workspace,role,scope_ids) VALUES($1,$2,'admin','super_admin','{}')",
              [input.id, contact.id],
            );
          }
          const now = new Date();
          await subscriptionCommand(c, "subscription.assign", input.id, {
            planId,
            status: "trial",
            startsAt: now.toISOString(),
            endsAt: new Date(
              now.getTime() + input.access.trialDays * 86400000,
            ).toISOString(),
            graceDays: 0,
            version: 0,
          });
          result = { id: input.id, slug, version: 1 };
        } else {
          const updated = await c.query(
            "UPDATE schools SET name=$3,contact_email=$4,contact_phone=$5,owner_name=$6,country=$7,timezone=$8,currency=$9,notes=$10,profile_version=profile_version+1 WHERE id=$1 AND profile_version=$2 RETURNING slug,profile_version",
            [
              input.id,
              input.version,
              p.name,
              p.contactEmail,
              p.contactPhone,
              p.ownerName,
              p.country,
              p.timezone,
              p.currency,
              p.notes,
            ],
          );
          if (!updated.rowCount) fail(409, "STALE_VERSION");
          result = {
            id: input.id,
            slug: updated.rows[0].slug,
            version: updated.rows[0].profile_version,
          };
        }
        await c.query(
          "INSERT INTO platform_audit(actor_id,event,subject_id,reason) VALUES($1,$2,$3,$4)",
          [
            actor,
            "tenant." + input.action,
            input.id,
            input.action === "create"
              ? "Tenant created with owner access and trial plan"
              : "Tenant contact profile updated; account credentials unchanged",
          ],
        );
        await c.query(
          "INSERT INTO tenant_commands(operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4)",
          [input.operationId, actor, requestHash, result],
        );
        return result;
      });
    },
  };
}

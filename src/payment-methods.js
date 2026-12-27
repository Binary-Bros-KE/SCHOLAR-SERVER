import { createHash, randomUUID } from "node:crypto";
import { authorizeWebAdmin } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";

// How an institution accepts money. Fee collection (admissions, admitting from an application)
// lists the active methods and asks for a payment reference only when the method needs one.
// financeAccount is the Finance ledger account the money lands in (cash, bank or mobile money).
export const FINANCE_ACCOUNTS = ["cash", "bank", "mobile_money"];
const DEFAULTS = [
  { name: "M-PESA", referenceRequired: true, codeLabel: "Till / paybill no.", secondaryLabel: "Account no.", financeAccount: "mobile_money" },
  { name: "Cash", referenceRequired: false, codeLabel: "", secondaryLabel: "", financeAccount: "cash" },
  { name: "Cheque", referenceRequired: true, codeLabel: "Payable to", secondaryLabel: "", financeAccount: "bank" },
  { name: "Card (PDQ)", referenceRequired: true, codeLabel: "Terminal ID", secondaryLabel: "", financeAccount: "bank" },
  { name: "Pesapal", referenceRequired: true, codeLabel: "Merchant ID", secondaryLabel: "", financeAccount: "bank" },
];
const select = `id,name,reference_required AS "referenceRequired",code_label AS "codeLabel",code,
 secondary_label AS "secondaryLabel",secondary_code AS "secondaryCode",finance_account AS "financeAccount",active,sort_order AS "sortOrder",version`;

// Adds the built-in methods the first time an institution's methods are read.
async function ensureSeeded(c, s) {
  const first = (
    await c.query("INSERT INTO payment_method_seeds(school_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING 1", [s])
  ).rowCount;
  if (!first) return;
  for (const [i, d] of DEFAULTS.entries())
    await c.query(
      "INSERT INTO payment_methods(school_id,id,name,reference_required,code_label,secondary_label,finance_account,sort_order) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING",
      [s, randomUUID(), d.name, d.referenceRequired, d.codeLabel, d.secondaryLabel, d.financeAccount, i + 1],
    );
}
export async function listPaymentMethods(c, s, { activeOnly = false } = {}) {
  await ensureSeeded(c, s);
  return (
    await c.query(
      `SELECT ${select} FROM payment_methods WHERE school_id=$1 AND ($2::boolean IS FALSE OR active) ORDER BY sort_order,lower(name)`,
      [s, activeOnly],
    )
  ).rows;
}
// The method a fee was paid with, checked against the institution's table. A reference is
// required when the method asks for one and money was actually paid.
export async function checkedPaymentMethod(c, s, id, amountMinor, reference) {
  await ensureSeeded(c, s);
  const method = (
    await c.query(`SELECT ${select} FROM payment_methods WHERE school_id=$1 AND id=$2 AND active FOR SHARE`, [s, id])
  ).rows[0];
  if (!method) fail(400, "PAYMENT_METHOD_UNAVAILABLE");
  if (method.referenceRequired && amountMinor > 0 && !reference) fail(400, "PAYMENT_REFERENCE_REQUIRED");
  return method;
}

const text = (value, max, field, required = false) => {
  if (value === undefined || value === null) value = "";
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim()))
    fail(400, "PAYMENT_METHOD_INVALID_" + field);
  return value.trim();
};
function methodInput(input) {
  v.fields(input, ["name", "referenceRequired", "codeLabel", "code", "secondaryLabel", "secondaryCode", "financeAccount", "active"]);
  if (!FINANCE_ACCOUNTS.includes(input.financeAccount)) fail(400, "PAYMENT_METHOD_INVALID_FINANCE_ACCOUNT");
  if (typeof input.referenceRequired !== "boolean" || typeof input.active !== "boolean") fail(400, "INVALID_INPUT");
  return {
    name: text(input.name, 60, "NAME", true),
    referenceRequired: input.referenceRequired,
    codeLabel: text(input.codeLabel, 40, "CODE"),
    code: text(input.code, 60, "CODE"),
    secondaryLabel: text(input.secondaryLabel, 40, "SECONDARY_CODE"),
    secondaryCode: text(input.secondaryCode, 60, "SECONDARY_CODE"),
    financeAccount: input.financeAccount,
    active: input.active,
  };
}

export function createPaymentMethodService(pool, { withSchool }) {
  // Configuring payment methods is a Super Admin (or owner) setting.
  const within = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        await authorizeWebAdmin(c, token, s, user.user_id, m, context);
        return work(c, user.user_id);
      },
      true,
    );
  return {
    paymentMethods(token, s, context) {
      return within(token, s, context, async (c) => ({ rows: await listPaymentMethods(c, s) }));
    },
    paymentMethodCommand(token, s, context, input) {
      v.fields(input, ["operationId", "action", "id", "version", "input"], ["operationId", "action"]);
      v.uuid(input.operationId);
      if (!["create", "update", "delete"].includes(input.action)) fail(400, "INVALID_INPUT");
      const body = input.action === "delete" ? null : methodInput(input.input);
      if (input.action !== "create") {
        v.uuid(input.id);
        if (!Number.isSafeInteger(input.version)) fail(400, "INVALID_INPUT");
      }
      const requestHash = createHash("sha256").update(JSON.stringify(canonicalAcademic(input))).digest("hex");
      return within(token, s, context, async (c, actor) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,921))", [s]);
        const old = (
          await c.query("SELECT * FROM payment_method_commands WHERE school_id=$1 AND operation_id=$2", [s, input.operationId])
        ).rows[0];
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== requestHash) fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        await ensureSeeded(c, s);
        const taken = async (name, except) =>
          (await c.query("SELECT 1 FROM payment_methods WHERE school_id=$1 AND lower(name)=lower($2) AND id<>$3", [s, name, except]))
            .rowCount;
        let result, before = null;
        if (input.action !== "create") {
          before = (
            await c.query(`SELECT ${select} FROM payment_methods WHERE school_id=$1 AND id=$2 FOR UPDATE`, [s, input.id])
          ).rows[0];
          if (!before) fail(404, "PAYMENT_METHOD_NOT_FOUND");
          if (before.version !== input.version) fail(409, "STALE_PAYMENT_METHOD");
        }
        if (input.action === "create") {
          const id = randomUUID();
          if (await taken(body.name, id)) fail(409, "PAYMENT_METHOD_NAME_TAKEN");
          const order = (await c.query("SELECT COALESCE(max(sort_order),0)+1 AS n FROM payment_methods WHERE school_id=$1", [s])).rows[0].n;
          result = (
            await c.query(
              `INSERT INTO payment_methods(school_id,id,name,reference_required,code_label,code,secondary_label,secondary_code,finance_account,active,sort_order,created_by)
               VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING ${select}`,
              [s, id, body.name, body.referenceRequired, body.codeLabel, body.code, body.secondaryLabel, body.secondaryCode, body.financeAccount, body.active, order, actor],
            )
          ).rows[0];
        } else if (input.action === "update") {
          if (await taken(body.name, input.id)) fail(409, "PAYMENT_METHOD_NAME_TAKEN");
          result = (
            await c.query(
              `UPDATE payment_methods SET name=$3,reference_required=$4,code_label=$5,code=$6,secondary_label=$7,secondary_code=$8,finance_account=$9,active=$10,
               version=version+1,updated_at=now() WHERE school_id=$1 AND id=$2 RETURNING ${select}`,
              [s, input.id, body.name, body.referenceRequired, body.codeLabel, body.code, body.secondaryLabel, body.secondaryCode, body.financeAccount, body.active],
            )
          ).rows[0];
        } else {
          // Past payments keep the method's name, so a method can be deleted at any time.
          await c.query("DELETE FROM payment_methods WHERE school_id=$1 AND id=$2", [s, input.id]);
          result = { id: input.id, deleted: true };
        }
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
          [s, actor, "payment-method." + input.action, result.id, { before, after: input.action === "delete" ? null : result }],
        );
        await c.query(
          "INSERT INTO payment_method_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, input.operationId, actor, requestHash, result],
        );
        return result;
      });
    },
  };
}

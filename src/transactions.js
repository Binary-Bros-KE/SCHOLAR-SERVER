import { randomUUID } from "node:crypto";
import { authorizeWebRoles } from "./web-context.js";
import { admissionDay } from "./domain/admissions.js";
import { fail } from "./errors.js";

// Finance → Transactions: every movement of money in one read-only list. Transactions are never
// entered by hand: the actions that move money record them (admission fees, Finance payments), and
// cancel them when they are undone (a reversed payment). Nothing is deleted.
// Prototype: categories and sources grow as more kinds of money are tracked.
export const CATEGORIES = {
  in: { fee: "Fee", event: "Event", other_income: "Other income" },
  out: { expense: "Expense", refund: "Refund", other_expense: "Other expense" },
};
const READERS = ["super_admin", "accountant", "auditor"];
const select = `t.id,t.number,t.direction,t.category,t.amount_minor::text AS "amountMinor",t.occurred_on::text AS "occurredOn",
 t.description,t.party,t.student_id AS "studentId",t.payment_method AS "paymentMethod",t.reference,t.source,t.status,
 t.cancelled_at AS "cancelledAt",t.cancel_reason AS "cancelReason",t.version,t.created_at AS "createdAt",
 NULLIF(concat_ws(' ',u.name),'') AS "createdBy",NULLIF(concat_ws(' ',cu.name),'') AS "cancelledBy"`;
const from = `transactions t LEFT JOIN users u ON u.id=t.created_by LEFT JOIN users cu ON cu.id=t.cancelled_by`;

// Records one transaction inside the caller's database transaction. `source`/`sourceId` link it
// to what produced it (an admission, a Finance payment), so it can be cancelled with that record.
export async function recordTransaction(c, s, actor, t) {
  if (!CATEGORIES[t.direction]?.[t.category]) fail(400, "TRANSACTION_INVALID_CATEGORY");
  await c.query("INSERT INTO transaction_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING", [s]);
  const n = (
    await c.query("UPDATE transaction_heads SET next_number=next_number+1 WHERE school_id=$1 RETURNING (next_number-1)::text AS n", [s])
  ).rows[0].n;
  const id = randomUUID(),
    number = `TXN-${t.occurredOn.slice(0, 4)}-${n.padStart(6, "0")}`;
  await c.query(
    `INSERT INTO transactions(school_id,id,number,direction,category,amount_minor,occurred_on,description,party,student_id,
     payment_method_id,payment_method,reference,source,source_id,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
    [
      s,
      id,
      number,
      t.direction,
      t.category,
      t.amountMinor,
      t.occurredOn,
      t.description ?? "",
      t.party ?? "",
      t.studentId ?? null,
      t.paymentMethodId ?? null,
      t.paymentMethod ?? "",
      t.reference ?? "",
      t.source,
      t.sourceId ?? null,
      actor,
    ],
  );
  return { id, number };
}
// Cancels the transaction produced by another record, e.g. when a Finance payment is reversed.
export async function cancelSourceTransaction(c, s, actor, source, sourceId, reason) {
  await c.query(
    "UPDATE transactions SET status='cancelled',cancelled_at=now(),cancelled_by=$5,cancel_reason=$4,version=version+1 WHERE school_id=$1 AND source=$2 AND source_id=$3 AND status='completed'",
    [s, source, sourceId, reason, actor],
  );
}

const FILTERS = ["all", "in", "out", "cancelled"];
// The page opens on this month (list and totals); "all" covers every transaction.
const PERIODS = ["month", "all"];
export function createTransactionService(pool, { withSchool }) {
  const within = (token, s, context, roles, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        await authorizeWebRoles(c, token, s, user.user_id, m, context, roles);
        return work(c, user.user_id);
      },
      true,
    );
  return {
    transactions(token, s, context, query = {}) {
      const filter = String(query.filter || "all"),
        period = String(query.period || "month"),
        search = String(query.search ?? "").trim(),
        offset = query.offset === undefined || query.offset === null || query.offset === "" ? 0 : Number(query.offset);
      if (!FILTERS.includes(filter) || !PERIODS.includes(period) || search.length > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000)
        fail(400, "INVALID_INPUT");
      return within(token, s, context, READERS, async (c) => {
        const today = admissionDay(),
          from_ = period === "month" ? today.slice(0, 7) + "-01" : "0001-01-01";
        // The filter and search; each query adds its own school_id and date condition.
        const matches = `($2='all' OR ($2='cancelled' AND t.status='cancelled') OR (t.status='completed' AND t.direction=$2))
              AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',t.number,t.description,t.party,t.reference,t.payment_method)))>0)`;
        const rows = (
          await c.query(
            `SELECT ${select} FROM ${from} WHERE t.school_id=$1 AND t.occurred_on>=$5::date AND ${matches}
             ORDER BY t.occurred_on DESC,t.created_at DESC LIMIT 51 OFFSET $4`,
            [s, filter, search, offset, from_],
          )
        ).rows;
        // How many transactions this view holds; the page uses it to carry on past this month.
        const matching = (
          await c.query(
            `SELECT count(*)::int AS n FROM transactions t WHERE t.school_id=$1 AND t.occurred_on>=$4::date AND ${matches}`,
            [s, filter, search, from_],
          )
        ).rows[0].n;
        // Matching transactions before this month, reached by paging on from this month's list.
        const older =
          period === "month"
            ? (
                await c.query(
                  `SELECT count(*)::int AS n FROM transactions t WHERE t.school_id=$1 AND t.occurred_on<$4::date AND ${matches}`,
                  [s, filter, search, from_],
                )
              ).rows[0].n
            : 0;
        // Totals count completed transactions only; cancelled ones are listed but never add up.
        const stats = (
          await c.query(
            `SELECT COALESCE(sum(amount_minor) FILTER (WHERE status='completed' AND direction='in'),0)::text AS "inMinor",
              COALESCE(sum(amount_minor) FILTER (WHERE status='completed' AND direction='out'),0)::text AS "outMinor",
              count(*) FILTER (WHERE status='completed' AND direction='in')::int AS "inCount",
              count(*) FILTER (WHERE status='completed' AND direction='out')::int AS "outCount",
              count(*) FILTER (WHERE status='cancelled')::int AS cancelled,
              count(*)::int AS total
             FROM transactions WHERE school_id=$1 AND occurred_on>=$2::date`,
            [s, from_],
          )
        ).rows[0];
        return {
          rows: rows.slice(0, 50),
          hasMore: rows.length > 50,
          matching,
          older,
          period,
          monthStart: today.slice(0, 7) + "-01",
          stats,
          categories: CATEGORIES,
          today,
        };
      });
    },
  };
}

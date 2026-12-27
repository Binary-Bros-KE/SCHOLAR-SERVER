import { createHash } from "node:crypto";
import { authorizeWebRoles, WEB_CONTEXT } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { admissionDay } from "./domain/admissions.js";
import { fail } from "./errors.js";
import { checkedPaymentMethod, listPaymentMethods } from "./payment-methods.js";
import { postJournal, recordFeePayment } from "./finance-payments.js";
import { cancelSourceTransaction } from "./transactions.js";
import { notifyUsers, studentUsers } from "./notifications.js";
import { hashToken } from "./security.js";
import * as v from "./validation.js";

// Fees: what each student owes for their course, what they have paid and what is left.
// The fee is the course fee agreed at admission (kept on the admission record); payments are
// the fee transactions in Finance → Transactions, so the deposit taken at admission counts too.
const READERS = ["super_admin", "accountant", "auditor"],
  RECORDERS = ["super_admin", "accountant"],
  FILTERS = ["all", "owing", "cleared"];
const civilDay = (x) => {
  const d = typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? new Date(x + "T00:00:00Z") : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== x) fail(400, "FEE_INVALID_DATE");
  return x;
};
const studentName = `concat_ws(' ',r.payload->>'firstName',r.payload->>'lastName')`;
// Per student: total fee across their admissions and the fee money received.
export const FEE_BALANCES = `
  billed AS (SELECT student_id,sum((payload#>>'{course,feeMinor}')::bigint) AS fee,max(created_at) AS admitted,
      (array_agg(payload#>>'{course,name}' ORDER BY created_at DESC))[1] AS course,
      (array_agg(payload->>'email' ORDER BY created_at DESC))[1] AS email,
      (array_agg(payload->>'phone' ORDER BY created_at DESC))[1] AS phone
    FROM student_admissions WHERE school_id=$1 GROUP BY student_id),
  paid AS (SELECT student_id,sum(amount_minor) AS paid,max(occurred_on) AS last
    FROM transactions WHERE school_id=$1 AND direction='in' AND category='fee' AND status='completed' AND student_id IS NOT NULL
    GROUP BY student_id),
  rows_ AS (SELECT r.entity_id AS id,${studentName} AS name,r.payload->>'admissionNumber' AS "admissionNumber",
      b.course,b.email,b.phone,COALESCE((r.payload->>'active')::boolean,true) AS active,
      b.fee::text AS "feeMinor",COALESCE(p.paid,0)::text AS "paidMinor",GREATEST(b.fee-COALESCE(p.paid,0),0)::text AS "balanceMinor",
      p.last::text AS "lastPaidOn",b.admitted,
      (SELECT z.name FROM cohort_members m JOIN cohorts z ON z.school_id=m.school_id AND z.id=m.cohort_id
        WHERE m.school_id=r.school_id AND m.student_id=r.entity_id AND m.left_at IS NULL ORDER BY m.joined_at DESC LIMIT 1) AS cohort
    FROM billed b JOIN sync_records r ON r.school_id=$1 AND r.entity_type='student' AND r.entity_id=b.student_id AND NOT r.deleted
    LEFT JOIN paid p ON p.student_id=b.student_id)`;

// One student's fee, payments and balance. Graduation checks the balance too.
export async function studentFees(c, s, studentId) {
  const row = (await c.query(`WITH ${FEE_BALANCES} SELECT * FROM rows_ WHERE id=$2`, [s, studentId])).rows[0];
  const courses = (
    await c.query(
      `SELECT payload#>>'{course,name}' AS name,payload#>>'{course,duration}' AS duration,(payload#>>'{course,feeMinor}') AS "feeMinor",
        payload->>'admissionDate' AS "admissionDate" FROM student_admissions WHERE school_id=$1 AND student_id=$2 ORDER BY created_at`,
      [s, studentId],
    )
  ).rows;
  // Cancelled payments are listed so a correction can be traced, but never count.
  const payments = (
    await c.query(
      `SELECT t.id AS "transactionId",p.id AS "paymentId",COALESCE(p.number,t.number) AS number,t.amount_minor::text AS "amountMinor",
        t.occurred_on::text AS "paidOn",t.description,t.payment_method AS "paymentMethod",t.reference,t.status,
        t.cancel_reason AS "cancelReason",t.cancelled_at AS "cancelledAt",NULLIF(u.name,'') AS "recordedBy"
       FROM transactions t LEFT JOIN finance_payments p ON p.school_id=t.school_id AND t.source='finance-payment' AND p.id=t.source_id
       LEFT JOIN users u ON u.id=t.created_by
       WHERE t.school_id=$1 AND t.student_id=$2 AND t.direction='in' AND t.category='fee'
       ORDER BY t.occurred_on DESC,t.created_at DESC LIMIT 500`,
      [s, studentId],
    )
  ).rows;
  return { student: row ?? null, courses, payments };
}

export function createFeeService(pool, { withSchool }) {
  const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
  const within = (token, s, context, roles, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        const role = await authorizeWebRoles(c, token, s, user.user_id, m, context, roles);
        return work(c, user.user_id, role);
      },
      true,
    );
  return {
    fees(token, s, context, query = {}) {
      const filter = String(query.filter || "all"),
        search = String(query.search ?? "").trim(),
        offset = query.offset === undefined || query.offset === null || query.offset === "" ? 0 : Number(query.offset);
      if (!FILTERS.includes(filter) || search.length > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000)
        fail(400, "INVALID_INPUT");
      return within(token, s, context, READERS, async (c, actor, role) => {
        const rows = (
          await c.query(
            `WITH ${FEE_BALANCES} SELECT * FROM rows_
             WHERE ($2='all' OR ($2='owing')=("balanceMinor"::bigint>0))
               AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',name,"admissionNumber",course,cohort,email,phone)))>0)
             ORDER BY "balanceMinor"::bigint DESC,lower(name),id LIMIT 51 OFFSET $4`,
            [s, filter, search, offset],
          )
        ).rows;
        const stats = (
          await c.query(
            `WITH ${FEE_BALANCES} SELECT COALESCE(sum("feeMinor"::bigint),0)::text AS "feeMinor",COALESCE(sum("paidMinor"::bigint),0)::text AS "paidMinor",
              COALESCE(sum("balanceMinor"::bigint),0)::text AS "balanceMinor",count(*) FILTER (WHERE "balanceMinor"::bigint>0)::int AS owing,
              count(*) FILTER (WHERE "balanceMinor"::bigint=0)::int AS cleared,count(*)::int AS students,
              (SELECT COALESCE(sum(amount_minor),0)::text FROM transactions WHERE school_id=$1 AND direction='in' AND category='fee'
                AND status='completed' AND occurred_on>=date_trunc('month',(now() AT TIME ZONE 'Africa/Nairobi'))::date) AS "monthMinor"
             FROM rows_`,
            [s],
          )
        ).rows[0];
        return {
          rows: rows.slice(0, 50),
          hasMore: rows.length > 50,
          stats,
          today: admissionDay(),
          canRecord: role !== "auditor",
          canCancel: role === "super_admin",
          paymentMethods: await listPaymentMethods(c, s, { activeOnly: true }),
        };
      });
    },
    feeStatement(token, s, context, id) {
      id = v.uuid(id);
      return within(token, s, context, READERS, async (c) => {
        const r = await studentFees(c, s, id);
        if (!r.student) fail(404, "STUDENT_NOT_FOUND");
        return { ...r, institution: (await one(c, "SELECT name FROM schools WHERE id=$1", [s]))?.name ?? "" };
      });
    },
    // The student's own fees, for the student dashboard.
    myFees(token, s, context) {
      return withSchool(
        token,
        s,
        false,
        async (c, user) => {
          if (!context?.[WEB_CONTEXT] || context.legacy || context.workspace !== "student") fail(403, "FORBIDDEN");
          if (!(await one(c, "SELECT 1 FROM browser_sessions WHERE token_hash=$1", [hashToken(token)]))) fail(401, "UNAUTHORIZED");
          const a = await one(c, "SELECT role,scope_ids FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='student'", [
            s,
            user.user_id,
          ]);
          if (!a || a.role !== "student" || a.scope_ids.length !== 1) fail(403, "WORKSPACE_FORBIDDEN");
          const r = await studentFees(c, s, a.scope_ids[0]);
          // Students see their receipts, not who recorded them or why a payment was cancelled.
          return {
            ...r,
            payments: r.payments.map(({ recordedBy, cancelReason, transactionId, paymentId, ...p }) => p),
            institution: (await one(c, "SELECT name FROM schools WHERE id=$1", [s]))?.name ?? "",
            // Where to pay: the institution's active methods and their paybill/till details.
            paymentMethods: (await listPaymentMethods(c, s, { activeOnly: true })).map(({ id, name, codeLabel, code, secondaryLabel, secondaryCode }) => ({
              id,
              name,
              codeLabel,
              code,
              secondaryLabel,
              secondaryCode,
            })),
          };
        },
        true,
      );
    },
    feeCommand(token, s, context, input) {
      v.fields(input, ["operationId", "action", "input"]);
      v.uuid(input.operationId);
      const body = input.input;
      if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "INVALID_INPUT");
      const hash = createHash("sha256").update(JSON.stringify(canonicalAcademic(input))).digest("hex");
      return within(token, s, context, RECORDERS, async (c, actor, role) => {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,920))", [s]);
        const old = await one(c, "SELECT * FROM finance_commands WHERE school_id=$1 AND operation_id=$2", [s, input.operationId]);
        if (old) {
          if (old.actor_id !== actor || old.request_hash !== hash) fail(409, "OPERATION_REUSED");
          return { ...old.response, replayed: true };
        }
        const today = admissionDay();
        let result, event, entity;
        if (input.action === "payment.record") {
          v.fields(body, ["studentId", "amountMinor", "paymentMethodId", "reference", "paidOn", "note"], ["studentId", "amountMinor", "paymentMethodId", "paidOn"]);
          const studentId = v.uuid(body.studentId);
          if (!Number.isSafeInteger(body.amountMinor) || body.amountMinor <= 0) fail(400, "FEE_INVALID_AMOUNT");
          const paidOn = civilDay(body.paidOn);
          if (paidOn > today) fail(400, "FEE_INVALID_DATE");
          const code = typeof body.reference === "string" ? body.reference.trim().toUpperCase().replace(/\s+/g, "") : "";
          if (!/^[A-Z0-9._/-]{0,40}$/.test(code)) fail(400, "FEE_INVALID_REFERENCE");
          const note = typeof body.note === "string" ? body.note.trim() : "";
          if (note.length > 200) fail(400, "FEE_INVALID_NOTE");
          const fees = await studentFees(c, s, studentId);
          if (!fees.student) fail(404, "STUDENT_NOT_FOUND");
          if (BigInt(body.amountMinor) > BigInt(fees.student.balanceMinor)) fail(409, "FEE_EXCEEDS_BALANCE");
          const method = await checkedPaymentMethod(c, s, body.paymentMethodId, body.amountMinor, code);
          // A method without its own reference (cash) is referenced by the admission number and a count.
          const count = (await one(c, "SELECT count(*)::int AS n FROM finance_payments WHERE school_id=$1 AND student_id=$2", [s, studentId])).n;
          const reference = (method.referenceRequired && code) || code || `${fees.student.admissionNumber}-P${count + 1}`.toUpperCase();
          const payment = await recordFeePayment(c, s, actor, {
            studentId,
            studentName: fees.student.name,
            amountMinor: body.amountMinor,
            account: method.financeAccount,
            reference,
            paidOn,
            year: paidOn.slice(0, 4),
            reason: note || "Fee payment",
            description: note ? `Fee payment · ${note}` : `Fee payment · ${fees.student.course}`,
            paymentMethod: method.name,
            paymentMethodId: method.id,
          });
          result = { paymentId: payment.id, receiptNumber: payment.number, balanceMinor: (BigInt(fees.student.balanceMinor) - BigInt(body.amountMinor)).toString() };
          const ksh = (m) => "KSh " + (Number(m) / 100).toLocaleString("en-KE", { maximumFractionDigits: 2 });
          await notifyUsers(c, s, await studentUsers(c, s, [studentId]), {
            kind: "fee.payment",
            title: `Payment received: ${ksh(body.amountMinor)}`,
            body: `Receipt ${payment.number} · balance ${ksh(result.balanceMinor)}`,
            page: "Fees",
          });
          event = "fee.payment_recorded";
          entity = studentId;
        } else if (input.action === "payment.cancel") {
          v.fields(body, ["paymentId", "reason"]);
          if (role !== "super_admin") fail(403, "FORBIDDEN");
          const id = v.uuid(body.paymentId);
          const reason = typeof body.reason === "string" ? body.reason.trim() : "";
          if (!reason || reason.length > 500) fail(400, "FEE_INVALID_REASON");
          const payment = await one(c, "SELECT * FROM finance_payments WHERE school_id=$1 AND id=$2 FOR UPDATE", [s, id]);
          if (!payment) fail(404, "FEE_PAYMENT_NOT_FOUND");
          if (payment.status === "reversed") fail(409, "FINANCE_ALREADY_REVERSED");
          const allocated = await one(c, "SELECT COALESCE(sum(amount_minor),0)::text AS n FROM finance_allocations WHERE school_id=$1 AND payment_id=$2 AND status='active'", [s, id]);
          if (BigInt(allocated.n) > 0n) fail(409, "FINANCE_UNALLOCATE_FIRST");
          const journal = await one(c, "SELECT id FROM finance_journals WHERE school_id=$1 AND source_id=$2 AND kind='payment'", [s, id]);
          if (!journal) fail(409, "FINANCE_JOURNAL_UNAVAILABLE");
          const entries = (await c.query("SELECT account,movement_minor FROM finance_entries WHERE school_id=$1 AND journal_id=$2", [s, journal.id])).rows;
          await postJournal(c, s, actor, {
            kind: "payment_reversal",
            sourceId: id,
            studentId: payment.student_id,
            entryDate: today,
            description: "Reversal " + payment.number + " / " + reason,
            reversesId: journal.id,
            entries: entries.map((x) => [x.account, -BigInt(x.movement_minor)]),
          });
          await cancelSourceTransaction(c, s, actor, "finance-payment", id, "Payment cancelled: " + reason);
          await c.query("UPDATE finance_payments SET status='reversed',version=version+1 WHERE school_id=$1 AND id=$2", [s, id]);
          await c.query("UPDATE finance_heads SET revision=revision+1 WHERE school_id=$1", [s]);
          result = { paymentId: id, receiptNumber: payment.number };
          event = "fee.payment_cancelled";
          entity = payment.student_id;
        } else fail(400, "FEE_INVALID_COMMAND");
        await c.query("INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)", [s, actor, event, entity, { ...body, ...result }]);
        await c.query("INSERT INTO finance_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)", [
          s,
          input.operationId,
          actor,
          hash,
          result,
        ]);
        return result;
      });
    },
  };
}

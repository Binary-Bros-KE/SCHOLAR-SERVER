import { randomUUID } from "node:crypto";
import { recordTransaction } from "./transactions.js";
import { fail } from "./errors.js";

// Posting money a student paid: the Finance payment and its receipt number, the ledger journal
// (money into cash/bank/mobile money, out of the student's account) and its entry in
// Finance → Transactions. Used by Finance's "Record payment" and by admission, so a fee paid
// at admission appears on the student's Finance account and statement like any other payment.
export const FINANCE_ACCOUNT_LABELS = { cash: "Cash", bank: "Bank", mobile_money: "Mobile money" };

export async function postJournal(c, s, actor, { kind, sourceId, studentId, entryDate, description, entries, reversesId = null }) {
  const id = randomUUID();
  await c.query(
    "INSERT INTO finance_journals(school_id,id,student_id,kind,source_id,reverses_id,entry_date,description,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [s, id, studentId, kind, sourceId, reversesId, entryDate, description, actor],
  );
  for (const [account, movement] of entries)
    await c.query("INSERT INTO finance_entries(school_id,journal_id,account,movement_minor) VALUES($1,$2,$3,$4)", [
      s,
      id,
      account,
      String(movement),
    ]);
  return id;
}

// `reference` must already be normalised (upper case, no spaces). The same account and reference
// can be used once, which also stops one M-PESA code paying two fees.
export async function recordFeePayment(
  c,
  s,
  actor,
  { id = randomUUID(), studentId, studentName, amountMinor, account, reference, paidOn, year, reason, description, paymentMethod = null, paymentMethodId = null },
) {
  if (!FINANCE_ACCOUNT_LABELS[account]) fail(400, "FINANCE_INVALID_METHOD");
  if (!/^[A-Z0-9][A-Z0-9._/-]{0,99}$/.test(reference)) fail(400, "FINANCE_INVALID_REFERENCE");
  const amount = BigInt(amountMinor);
  if (
    (
      await c.query("SELECT 1 FROM finance_payments WHERE school_id=$1 AND (id=$2 OR (method=$3 AND reference=$4))", [
        s,
        id,
        account,
        reference,
      ])
    ).rowCount
  )
    fail(409, "FINANCE_DUPLICATE_PAYMENT");
  await c.query("INSERT INTO finance_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING", [s]);
  const n = (
      await c.query(
        "UPDATE finance_heads SET next_receipt=next_receipt+1 WHERE school_id=$1 RETURNING (next_receipt-1)::text AS value",
        [s],
      )
    ).rows[0].value,
    number = `RCP-${year}-${n.padStart(6, "0")}`;
  const payment = (
    await c.query(
      "INSERT INTO finance_payments(school_id,id,student_id,number,amount_minor,method,reference,paid_on,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *,paid_on::text AS paid_on",
      [s, id, studentId, number, amount.toString(), account, reference, paidOn, reason],
    )
  ).rows[0];
  await recordTransaction(c, s, actor, {
    direction: "in",
    category: "fee",
    amountMinor: amount.toString(),
    occurredOn: paidOn,
    description: description ? `${description} · ${number}` : "Fee payment " + number,
    party: studentName,
    studentId,
    paymentMethodId,
    paymentMethod: paymentMethod ?? FINANCE_ACCOUNT_LABELS[account],
    reference,
    source: "finance-payment",
    sourceId: id,
  });
  await postJournal(c, s, actor, {
    kind: "payment",
    sourceId: id,
    studentId,
    entryDate: paidOn,
    description: number + " / " + reference,
    entries: [
      [account, amount],
      ["student_control", -amount],
    ],
  });
  // Finance pages compare this revision to notice changes made elsewhere.
  await c.query("UPDATE finance_heads SET revision=revision+1 WHERE school_id=$1", [s]);
  return payment;
}

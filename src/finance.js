import { createHash, randomUUID } from "node:crypto";
import { hashToken } from "./security.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";
import { WEB_CONTEXT, authorizeWebRoles } from "./web-context.js";
import { canonicalAcademic } from "./domain/academics.js";
import { admissionDay } from "./domain/admissions.js";
import { feeItems, minorAmount } from "./domain/finance.js";
export function createFinanceService(pool, { withSchool }) {
  const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];
  const within = (token, s, context, write, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, actor, m) => {
        const role = await authorizeWebRoles(
          c,
          token,
          s,
          actor.user_id,
          m,
          context,
          write
            ? ["super_admin", "accountant"]
            : ["super_admin", "accountant", "auditor"],
        );
        return work(c, actor.user_id, role);
      },
      true,
    );
  async function head(c, s) {
    await c.query(
      "INSERT INTO finance_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
      [s],
    );
    return one(
      c,
      "SELECT revision::text FROM finance_heads WHERE school_id=$1 FOR SHARE",
      [s],
    );
  }
  function date(value) {
    if (
      typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value
    )
      fail(400, "FINANCE_INVALID_DATE");
    return value;
  }
  function checked(fn) {
    try {
      return fn();
    } catch (e) {
      if (e.code?.startsWith("FINANCE_")) fail(400, e.code);
      throw e;
    }
  }
  const version = (r, input) => {
    if (r.version !== input.version) fail(409, "STALE_FINANCE_RECORD");
  };
  async function student(c, s, id) {
    v.uuid(id);
    const r = await one(
      c,
      "SELECT entity_id AS id,payload FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted",
      [s, id],
    );
    if (!r) fail(404, "NOT_FOUND");
    return r;
  }
  async function entity(c, s, id, kind) {
    v.uuid(id);
    const r = await one(
      c,
      "SELECT payload FROM academic_entities WHERE school_id=$1 AND id=$2 AND kind=$3",
      [s, id, kind],
    );
    if (!r) fail(409, "FINANCE_REFERENCE_UNAVAILABLE");
    return r.payload;
  }
  async function totals(c, s, studentId = null) {
    const r = await one(
      c,
      `SELECT
      COALESCE((SELECT sum(amount_minor) FROM finance_invoices WHERE school_id=$1 AND ($2::uuid IS NULL OR student_id=$2) AND status='issued'),0)::text AS invoiced,
      COALESCE((SELECT sum(amount_minor) FROM finance_payments WHERE school_id=$1 AND ($2::uuid IS NULL OR student_id=$2) AND status='posted'),0)::text AS collected,
      COALESCE((SELECT sum(amount_minor) FROM finance_allocations WHERE school_id=$1 AND ($2::uuid IS NULL OR student_id=$2) AND status='active'),0)::text AS allocated,
      COALESCE((SELECT sum(e.movement_minor) FROM finance_entries e JOIN finance_journals j ON j.school_id=e.school_id AND j.id=e.journal_id WHERE e.school_id=$1 AND ($2::uuid IS NULL OR j.student_id=$2) AND e.account='student_control'),0)::text AS control`,
      [s, studentId],
    );
    return {
      invoiced: r.invoiced,
      collected: r.collected,
      allocated: r.allocated,
      outstanding: String(BigInt(r.invoiced) - BigInt(r.allocated)),
      unallocated: String(BigInt(r.collected) - BigInt(r.allocated)),
      balance: r.control,
    };
  }
  async function post(
    c,
    s,
    actor,
    {
      kind,
      sourceId,
      studentId,
      entryDate,
      description,
      entries,
      reversesId = null,
    },
  ) {
    const id = randomUUID();
    await c.query(
      "INSERT INTO finance_journals(school_id,id,student_id,kind,source_id,reverses_id,entry_date,description,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [
        s,
        id,
        studentId,
        kind,
        sourceId,
        reversesId,
        entryDate,
        description,
        actor,
      ],
    );
    for (const [account, movement] of entries)
      await c.query(
        "INSERT INTO finance_entries(school_id,journal_id,account,movement_minor) VALUES($1,$2,$3,$4)",
        [s, id, account, String(movement)],
      );
    return id;
  }
  async function allocated(c, s, column, id) {
    return BigInt(
      (
        await one(
          c,
          `SELECT COALESCE(sum(amount_minor),0)::text AS amount FROM finance_allocations WHERE school_id=$1 AND ${column}=$2 AND status='active'`,
          [s, id],
        )
      ).amount,
    );
  }
  async function account(c, s, id) {
    const person = await student(c, s, id);
    const invoices = (
      await c.query(
        "SELECT *,issued_on::text AS issued_on FROM finance_invoices WHERE school_id=$1 AND student_id=$2 ORDER BY created_at,id LIMIT 1001",
        [s, id],
      )
    ).rows;
    const payments = (
      await c.query(
        "SELECT *,paid_on::text AS paid_on FROM finance_payments WHERE school_id=$1 AND student_id=$2 ORDER BY created_at,id LIMIT 1001",
        [s, id],
      )
    ).rows;
    const allocations = (
      await c.query(
        "SELECT * FROM finance_allocations WHERE school_id=$1 AND student_id=$2 ORDER BY created_at,id LIMIT 2001",
        [s, id],
      )
    ).rows;
    const statement = (
      await c.query(
        "SELECT j.id,j.kind,j.source_id,j.entry_date::text,j.description,j.created_at,j.posting_order::text,e.movement_minor::text FROM finance_journals j JOIN finance_entries e ON e.school_id=j.school_id AND e.journal_id=j.id AND e.account='student_control' WHERE j.school_id=$1 AND j.student_id=$2 ORDER BY j.entry_date,j.posting_order LIMIT 2001",
        [s, id],
      )
    ).rows;
    const registrations = (
      await c.query(
        "SELECT id,program_id,intake_id,status FROM student_program_registrations WHERE school_id=$1 AND student_id=$2 ORDER BY admitted_at,id LIMIT 101",
        [s, id],
      )
    ).rows;
    if (
      invoices.length > 1000 ||
      payments.length > 1000 ||
      allocations.length > 2000 ||
      statement.length > 2000 ||
      registrations.length > 100
    )
      fail(413, "FINANCE_CONTEXT_LIMIT");
    const sum = (column, id) =>
      allocations
        .filter((x) => x[column] === id && x.status === "active")
        .reduce((total, row) => total + BigInt(row.amount_minor), 0n);
    for (const invoice of invoices) {
      invoice.allocated_minor = String(sum("invoice_id", invoice.id));
      invoice.outstanding_minor =
        invoice.status === "issued"
          ? String(
              BigInt(invoice.amount_minor) - BigInt(invoice.allocated_minor),
            )
          : "0";
    }
    for (const payment of payments) {
      payment.allocated_minor = String(sum("payment_id", payment.id));
      payment.unallocated_minor =
        payment.status === "posted"
          ? String(
              BigInt(payment.amount_minor) - BigInt(payment.allocated_minor),
            )
          : "0";
    }
    let balance = 0n;
    for (const row of statement) {
      balance += BigInt(row.movement_minor);
      row.balance_minor = String(balance);
    }
    const result = {
      student: {
        id: person.id,
        firstName: person.payload.firstName,
        lastName: person.payload.lastName,
        admissionNumber: person.payload.admissionNumber,
      },
      registrations,
      invoices,
      payments,
      allocations,
      statement,
      summary: await totals(c, s, id),
    };
    if (Buffer.byteLength(JSON.stringify(result)) > 1048576)
      fail(413, "FINANCE_CONTEXT_LIMIT");
    return result;
  }
  return {
    async financeCatalog(token, s, context, query = {}) {
      return within(token, s, context, false, async (c, actor, role) => {
        const { revision } = await head(c, s);
        if (query.revision && query.revision !== revision)
          fail(409, "FINANCE_CATALOG_CHANGED");
        if (query.after) v.uuid(query.after);
        const rows = (
          await c.query(
            "SELECT id,'fee' AS kind,version,payload FROM finance_fees WHERE school_id=$1 AND ($2::uuid IS NULL OR id>$2) ORDER BY id LIMIT 101",
            [s, query.after || null],
          )
        ).rows;
        const result = {
          records: rows.slice(0, 100),
          revision,
          next: rows.length > 100 ? rows[99].id : null,
        };
        if (!query.after) {
          result.academics = (
            await c.query(
              "SELECT id,kind,payload FROM academic_entities WHERE school_id=$1 AND kind IN ('program','period','year') ORDER BY id LIMIT 2001",
              [s],
            )
          ).rows;
          if (result.academics.length > 2000)
            fail(413, "FINANCE_CONTEXT_LIMIT");
          result.summary = await totals(c, s);
          result.capabilities = {
            post: role !== "auditor",
            manageFees: role === "super_admin",
            reverse: role === "super_admin",
          };
        }
        if (Buffer.byteLength(JSON.stringify(result)) > 1048576)
          fail(413, "FINANCE_CONTEXT_LIMIT");
        return result;
      });
    },
    async financeStudents(token, s, context, query = {}) {
      return within(token, s, context, false, async (c) => {
        if (query.after) v.uuid(query.after);
        const search = String(query.search ?? "").trim();
        if (search.length > 100) fail(400, "INVALID_INPUT");
        const rows = (
          await c.query(
            "SELECT entity_id AS id,payload->>'firstName' AS \"firstName\",payload->>'lastName' AS \"lastName\",payload->>'admissionNumber' AS \"admissionNumber\" FROM sync_records WHERE school_id=$1 AND entity_type='student' AND NOT deleted AND ($2::uuid IS NULL OR entity_id>$2) AND ($3='' OR position(lower($3) IN lower(concat_ws(' ',payload->>'firstName',payload->>'lastName',payload->>'admissionNumber')))>0) ORDER BY entity_id LIMIT 51",
            [s, query.after || null, search],
          )
        ).rows;
        return {
          records: rows.slice(0, 50),
          next: rows.length > 50 ? rows[49].id : null,
        };
      });
    },
    async studentPortal(token, s, context) {
      return withSchool(
        token,
        s,
        false,
        async (c, user) => {
          if (
            !context?.[WEB_CONTEXT] ||
            context.legacy ||
            context.workspace !== "student"
          )
            fail(403, "FORBIDDEN");
          if (
            !(await one(
              c,
              "SELECT 1 FROM browser_sessions WHERE token_hash=$1",
              [hashToken(token)],
            ))
          )
            fail(401, "UNAUTHORIZED");
          const assignment = await one(
            c,
            "SELECT role,scope_ids FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='student' FOR SHARE",
            [s, user.user_id],
          );
          if (
            assignment?.role !== "student" ||
            assignment.scope_ids.length !== 1
          )
            fail(403, "WORKSPACE_FORBIDDEN");
          const id = assignment.scope_ids[0];
          const person = await student(c, s, id);
          if (!person.payload.active) fail(403, "WORKSPACE_FORBIDDEN");
          await head(c, s);
          const data = await account(c, s, id);
          return {
            student: data.student,
            summary: data.summary,
            invoices: data.invoices.map((x) => ({
              id: x.id,
              number: x.number,
              issued_on: x.issued_on,
              status: x.status,
              amount_minor: x.amount_minor,
              outstanding_minor: x.outstanding_minor,
              name: x.payload.name,
              dueOn: x.payload.dueOn,
            })),
            receipts: data.payments.map((x) => ({
              id: x.id,
              number: x.number,
              paid_on: x.paid_on,
              status: x.status,
              amount_minor: x.amount_minor,
              unallocated_minor: x.unallocated_minor,
              method: x.method,
            })),
            statement: data.statement.map((x) => ({
              id: x.id,
              entry_date: x.entry_date,
              kind: x.kind,
              movement_minor: x.movement_minor,
              balance_minor: x.balance_minor,
            })),
          };
        },
        true,
      );
    },
    async financeStudent(token, s, context, id) {
      return within(token, s, context, false, async (c) => {
        await head(c, s);
        return account(c, s, id);
      });
    },
    async financeCommand(token, s, context, request) {
      v.fields(request, ["operationId", "subjectId", "action", "input"]);
      v.uuid(request.operationId);
      v.uuid(request.subjectId);
      return within(token, s, context, true, async (c, actor, role) => {
        // Share the existing admission -> academic lock order before the finance lock.
        await c.query(
          "INSERT INTO admission_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await c.query(
          "SELECT revision FROM admission_heads WHERE school_id=$1 FOR UPDATE",
          [s],
        );
        await c.query(
          "INSERT INTO academic_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await c.query(
          "SELECT revision FROM academic_heads WHERE school_id=$1 FOR SHARE",
          [s],
        );
        await c.query(
          "INSERT INTO finance_heads(school_id) VALUES($1) ON CONFLICT DO NOTHING",
          [s],
        );
        await c.query(
          "SELECT revision FROM finance_heads WHERE school_id=$1 FOR UPDATE",
          [s],
        );
        const { action, subjectId: id, input } = request;
        if (
          [
            "fee.save",
            "invoice.reverse",
            "payment.reverse",
            "allocation.void",
          ].includes(action) &&
          role !== "super_admin"
        )
          fail(403, "FINANCE_APPROVAL_REQUIRED");
        const hash = createHash("sha256")
            .update(JSON.stringify(canonicalAcademic(request)))
            .digest("hex"),
          receipt = await one(
            c,
            "SELECT * FROM finance_commands WHERE school_id=$1 AND operation_id=$2",
            [s, request.operationId],
          );
        if (receipt) {
          if (receipt.actor_id !== actor || receipt.request_hash !== hash)
            fail(409, "OPERATION_REUSED");
          return receipt.response;
        }
        let result,
          studentId = null;
        const today = admissionDay();
        if (action === "fee.save") {
          v.fields(input, ["version", "payload", "reason"]);
          v.fields(input.payload, [
            "name",
            "programId",
            "periodId",
            "items",
            "status",
          ]);
          const p = input.payload;
          await entity(c, s, p.programId, "program");
          await entity(c, s, p.periodId, "period");
          const payload = {
            name: v.text(p.name, 150),
            programId: p.programId,
            periodId: p.periodId,
            items: checked(() => feeItems(p.items)),
            status: p.status,
            currency: "KES",
          };
          if (!["draft", "active", "archived"].includes(p.status))
            fail(400, "FINANCE_INVALID_STATUS");
          const old = await one(
            c,
            "SELECT version,payload FROM finance_fees WHERE school_id=$1 AND id=$2",
            [s, id],
          );
          if ((old?.version ?? 0) !== input.version)
            fail(409, "STALE_FINANCE_RECORD");
          if (
            old &&
            old.payload.status !== "draft" &&
            (p.status !== "archived" ||
              JSON.stringify(
                canonicalAcademic({ ...payload, status: old.payload.status }),
              ) !== JSON.stringify(canonicalAcademic(old.payload)))
          )
            fail(409, "FINANCE_FEE_LOCKED");
          result = await one(
            c,
            "INSERT INTO finance_fees(school_id,id,payload) VALUES($1,$2,$3) ON CONFLICT(school_id,id) DO UPDATE SET version=finance_fees.version+1,payload=$3 RETURNING *",
            [s, id, payload],
          );
        } else if (action === "invoice.issue") {
          v.fields(input, [
            "registrationId",
            "feeId",
            "feeVersion",
            "dueOn",
            "reason",
          ]);
          v.uuid(input.registrationId);
          v.uuid(input.feeId);
          date(input.dueOn);
          if (input.dueOn < today) fail(400, "FINANCE_INVALID_DATE");
          const r = await one(
            c,
            "SELECT * FROM student_program_registrations WHERE school_id=$1 AND id=$2",
            [s, input.registrationId],
          );
          if (!r) fail(404, "NOT_FOUND");
          studentId = r.student_id;
          const person = await student(c, s, studentId);
          if (
            !person.payload.active ||
            !["pending_registration", "active"].includes(r.status)
          )
            fail(409, "FINANCE_REGISTRATION_UNAVAILABLE");
          const fee = await one(
            c,
            "SELECT * FROM finance_fees WHERE school_id=$1 AND id=$2",
            [s, input.feeId],
          );
          if (!fee) fail(404, "NOT_FOUND");
          if (fee.version !== input.feeVersion)
            fail(409, "STALE_FINANCE_RECORD");
          const p = fee.payload,
            period = await entity(c, s, p.periodId, "period"),
            program = await entity(c, s, p.programId, "program"),
            year = await entity(c, s, period.yearId, "year");
          if (
            p.status !== "active" ||
            p.programId !== r.program_id ||
            program.status !== "active" ||
            period.status === "closed" ||
            year.status !== "open"
          )
            fail(409, "FINANCE_FEE_UNAVAILABLE");
          if (
            await one(
              c,
              "SELECT 1 FROM finance_invoices WHERE school_id=$1 AND (id=$2 OR (registration_id=$3 AND fee_id=$4 AND period_id=$5 AND status='issued'))",
              [s, id, r.id, fee.id, p.periodId],
            )
          )
            fail(409, "FINANCE_DUPLICATE_BILL");
          const amount = checked(() =>
              minorAmount(
                p.items.reduce((total, item) => total + item.amountMinor, 0),
              ),
            ),
            n = (
              await one(
                c,
                "UPDATE finance_heads SET next_invoice=next_invoice+1 WHERE school_id=$1 RETURNING (next_invoice-1)::text AS value",
                [s],
              )
            ).value,
            number = `INV-${today.slice(0, 4)}-${n.padStart(6, "0")}`;
          result = await one(
            c,
            "INSERT INTO finance_invoices(school_id,id,student_id,registration_id,fee_id,fee_version,period_id,number,amount_minor,payload,issued_on) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *,issued_on::text AS issued_on",
            [
              s,
              id,
              studentId,
              r.id,
              fee.id,
              fee.version,
              p.periodId,
              number,
              amount,
              {
                name: p.name,
                items: p.items,
                currency: "KES",
                dueOn: input.dueOn,
              },
              today,
            ],
          );
          await post(c, s, actor, {
            kind: "invoice",
            sourceId: id,
            studentId,
            entryDate: today,
            description: number,
            entries: [
              ["student_control", amount],
              ["fee_income", -amount],
            ],
          });
        } else if (action === "payment.record") {
          v.fields(input, [
            "studentId",
            "amountMinor",
            "method",
            "reference",
            "paidOn",
            "reason",
          ]);
          const person = await student(c, s, input.studentId);
          studentId = person.id;
          const amount = checked(() => minorAmount(input.amountMinor));
          date(input.paidOn);
          if (input.paidOn > today) fail(400, "FINANCE_INVALID_DATE");
          if (!["cash", "bank", "mobile_money"].includes(input.method))
            fail(400, "FINANCE_INVALID_METHOD");
          const reference = v
            .text(input.reference, 150)
            .normalize("NFKC")
            .replace(/\s/g, "")
            .toUpperCase();
          if (!/^[A-Z0-9][A-Z0-9._/-]{0,99}$/.test(reference))
            fail(400, "FINANCE_INVALID_REFERENCE");
          if (
            await one(
              c,
              "SELECT 1 FROM finance_payments WHERE school_id=$1 AND (id=$2 OR (method=$3 AND reference=$4))",
              [s, id, input.method, reference],
            )
          )
            fail(409, "FINANCE_DUPLICATE_PAYMENT");
          const n = (
              await one(
                c,
                "UPDATE finance_heads SET next_receipt=next_receipt+1 WHERE school_id=$1 RETURNING (next_receipt-1)::text AS value",
                [s],
              )
            ).value,
            number = `RCP-${today.slice(0, 4)}-${n.padStart(6, "0")}`;
          result = await one(
            c,
            "INSERT INTO finance_payments(school_id,id,student_id,number,amount_minor,method,reference,paid_on,reason) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *,paid_on::text AS paid_on",
            [
              s,
              id,
              studentId,
              number,
              amount,
              input.method,
              reference,
              input.paidOn,
              v.text(input.reason, 2000),
            ],
          );
          await post(c, s, actor, {
            kind: "payment",
            sourceId: id,
            studentId,
            entryDate: input.paidOn,
            description: number + " / " + reference,
            entries: [
              [input.method, amount],
              ["student_control", -amount],
            ],
          });
        } else if (action === "allocation.create") {
          v.fields(input, [
            "paymentId",
            "invoiceId",
            "paymentVersion",
            "invoiceVersion",
            "amountMinor",
            "reason",
          ]);
          v.uuid(input.paymentId);
          v.uuid(input.invoiceId);
          const payment = await one(
              c,
              "SELECT * FROM finance_payments WHERE school_id=$1 AND id=$2",
              [s, input.paymentId],
            ),
            invoice = await one(
              c,
              "SELECT * FROM finance_invoices WHERE school_id=$1 AND id=$2",
              [s, input.invoiceId],
            );
          if (!payment || !invoice) fail(404, "NOT_FOUND");
          if (
            payment.version !== input.paymentVersion ||
            invoice.version !== input.invoiceVersion
          )
            fail(409, "STALE_FINANCE_RECORD");
          if (
            payment.status !== "posted" ||
            invoice.status !== "issued" ||
            payment.student_id !== invoice.student_id
          )
            fail(409, "FINANCE_ALLOCATION_UNAVAILABLE");
          const amount = BigInt(checked(() => minorAmount(input.amountMinor)));
          studentId = payment.student_id;
          if (
            amount >
              BigInt(payment.amount_minor) -
                (await allocated(c, s, "payment_id", payment.id)) ||
            amount >
              BigInt(invoice.amount_minor) -
                (await allocated(c, s, "invoice_id", invoice.id))
          )
            fail(409, "FINANCE_ALLOCATION_EXCEEDS_BALANCE");
          if (
            await one(
              c,
              "SELECT 1 FROM finance_allocations WHERE school_id=$1 AND id=$2",
              [s, id],
            )
          )
            fail(409, "FINANCE_RECORD_EXISTS");
          result = await one(
            c,
            "INSERT INTO finance_allocations(school_id,id,student_id,payment_id,invoice_id,amount_minor,reason,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",
            [
              s,
              id,
              studentId,
              payment.id,
              invoice.id,
              String(amount),
              v.text(input.reason, 2000),
              actor,
            ],
          );
          await c.query(
            "UPDATE finance_payments SET version=version+1 WHERE school_id=$1 AND id=$2",
            [s, payment.id],
          );
          await c.query(
            "UPDATE finance_invoices SET version=version+1 WHERE school_id=$1 AND id=$2",
            [s, invoice.id],
          );
        } else if (action === "allocation.void") {
          v.fields(input, ["version", "reason"]);
          const old = await one(
            c,
            "SELECT * FROM finance_allocations WHERE school_id=$1 AND id=$2",
            [s, id],
          );
          if (!old) fail(404, "NOT_FOUND");
          version(old, input);
          if (old.status !== "active") fail(409, "FINANCE_ALREADY_REVERSED");
          studentId = old.student_id;
          result = await one(
            c,
            "UPDATE finance_allocations SET status='voided',version=version+1,void_reason=$3,voided_by=$4,voided_at=now() WHERE school_id=$1 AND id=$2 RETURNING *",
            [s, id, v.text(input.reason, 2000), actor],
          );
          await c.query(
            "UPDATE finance_payments SET version=version+1 WHERE school_id=$1 AND id=$2",
            [s, old.payment_id],
          );
          await c.query(
            "UPDATE finance_invoices SET version=version+1 WHERE school_id=$1 AND id=$2",
            [s, old.invoice_id],
          );
        } else if (["invoice.reverse", "payment.reverse"].includes(action)) {
          v.fields(input, ["version", "reason"]);
          const invoice = action === "invoice.reverse",
            table = invoice ? "finance_invoices" : "finance_payments",
            kind = invoice ? "invoice" : "payment";
          const old = await one(
            c,
            `SELECT * FROM ${table} WHERE school_id=$1 AND id=$2`,
            [s, id],
          );
          if (!old) fail(404, "NOT_FOUND");
          version(old, input);
          if (old.status === "reversed") fail(409, "FINANCE_ALREADY_REVERSED");
          studentId = old.student_id;
          if (
            (await allocated(c, s, invoice ? "invoice_id" : "payment_id", id)) >
            0n
          )
            fail(409, "FINANCE_UNALLOCATE_FIRST");
          const journal = await one(
            c,
            "SELECT id FROM finance_journals WHERE school_id=$1 AND source_id=$2 AND kind=$3",
            [s, id, kind],
          );
          if (!journal) fail(409, "FINANCE_JOURNAL_UNAVAILABLE");
          const entries = (
            await c.query(
              "SELECT account,movement_minor FROM finance_entries WHERE school_id=$1 AND journal_id=$2",
              [s, journal.id],
            )
          ).rows;
          await post(c, s, actor, {
            kind: kind + "_reversal",
            sourceId: id,
            studentId,
            entryDate: today,
            description:
              "Reversal " + old.number + " / " + v.text(input.reason, 2000),
            reversesId: journal.id,
            entries: entries.map((x) => [x.account, -BigInt(x.movement_minor)]),
          });
          result = await one(
            c,
            `UPDATE ${table} SET status='reversed',version=version+1 WHERE school_id=$1 AND id=$2 RETURNING *,${invoice ? "issued_on" : "paid_on"}::text AS ${invoice ? "issued_on" : "paid_on"}`,
            [s, id],
          );
        } else fail(400, "FINANCE_INVALID_COMMAND");
        const reason = v.text(input.reason, 2000);
        await c.query(
          "INSERT INTO audit_events(school_id,actor_id,event,entity_id,details) VALUES($1,$2,$3,$4,$5)",
          [s, actor, "finance." + action, id, { reason, studentId }],
        );
        await c.query(
          "UPDATE finance_heads SET revision=revision+1 WHERE school_id=$1",
          [s],
        );
        const response = { record: result };
        await c.query(
          "INSERT INTO finance_commands(school_id,operation_id,actor_id,request_hash,response) VALUES($1,$2,$3,$4,$5)",
          [s, request.operationId, actor, hash, response],
        );
        return response;
      });
    },
  };
}

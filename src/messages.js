import { transaction } from "./database.js";
import { authorizeWebRoles } from "./web-context.js";
import { studentFees } from "./fees.js";
import { hashToken, issueToken } from "./security.js";
import { requiredDeposit } from "./domain/admission-settings.js";
import { loadAdmissionSettings } from "./application-mail.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";

// Staff message one student, applicant or graduate: by email through the institution's own mail
// server, or by WhatsApp opened on the sender's computer (recorded, not sent from here). The
// message is written in the browser from the details returned by messageContext, and can be
// edited before sending. Fee receipts can be shared as a public link.
const SENDERS = ["super_admin", "registrar", "accountant", "academic_admin"];
const KINDS = ["acknowledgement", "admission", "reminder", "statement", "receipt", "custom"];
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const one = async (c, sql, args) => (await c.query(sql, args)).rows[0];

async function institutionName(c, s) {
  return (
    (await one(c, "SELECT payload->>'name' AS name FROM institution_profiles WHERE school_id=$1", [s]))?.name ||
    (await one(c, "SELECT name FROM schools WHERE id=$1", [s])).name
  );
}

// The fee details a message or receipt needs; cancelled payments are left out.
async function studentSummary(c, s, id) {
  const record = await one(
    c,
    "SELECT payload FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted",
    [s, id],
  );
  if (!record) fail(404, "NOT_FOUND");
  const fees = await studentFees(c, s, id),
    p = record.payload,
    f = fees.student;
  return {
    name: [p.firstName, p.lastName].filter(Boolean).join(" "),
    firstName: p.firstName ?? "",
    email: f?.email ?? "",
    phone: f?.phone ?? "",
    admissionNumber: p.admissionNumber ?? "",
    course: f?.course ?? "",
    feeMinor: f?.feeMinor ?? "0",
    paidMinor: f?.paidMinor ?? "0",
    balanceMinor: f?.balanceMinor ?? "0",
    overdueMinor: f?.overdueMinor ?? "0",
    nextDueOn: f?.nextDueOn ?? null,
    payments: fees.payments
      .filter((x) => x.status === "completed")
      .slice(0, 20)
      .map((x) => ({
        transactionId: x.transactionId,
        number: x.number,
        amountMinor: x.amountMinor,
        paidOn: x.paidOn,
        paymentMethod: x.paymentMethod,
        reference: x.reference,
      })),
  };
}

export function createMessageService(pool, { withSchool, mailer }) {
  const within = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user, m) => {
        await authorizeWebRoles(c, token, s, user.user_id, m, context, SENDERS);
        return work(c, user.user_id);
      },
      true,
    );
  // A graduate is messaged as the student they were.
  async function subjectOf(c, s, type, id) {
    if (!["student", "application", "graduate"].includes(type)) fail(400, "INVALID_INPUT");
    id = v.uuid(id);
    if (type !== "graduate") return { type, id };
    const g = await one(c, "SELECT student_id FROM graduations WHERE school_id=$1 AND id=$2", [s, id]);
    if (!g) fail(404, "NOT_FOUND");
    return { type: "student", id: g.student_id };
  }
  return {
    messageContext(token, s, context, query) {
      return within(token, s, context, async (c) => {
        const subject = await subjectOf(c, s, String(query.type ?? ""), query.id);
        const { settings } = await loadAdmissionSettings(c, s);
        let person;
        if (subject.type === "student") person = await studentSummary(c, s, subject.id);
        else {
          const a = await one(
            c,
            "SELECT id,course_id,course_name,status,decision,payload FROM student_applications WHERE school_id=$1 AND id=$2",
            [s, subject.id],
          );
          if (!a) fail(404, "NOT_FOUND");
          const course = await one(c, "SELECT payload FROM courses WHERE school_id=$1 AND id=$2", [s, a.course_id]);
          const feeMinor = Number(course?.payload.feeMinor ?? 0);
          person = {
            name: [a.payload.firstName, a.payload.lastName].filter(Boolean).join(" "),
            firstName: a.payload.firstName ?? "",
            email: a.payload.email ?? "",
            phone: a.payload.phone ?? "",
            course: a.course_name,
            status: a.status,
            reference: a.id,
            feeMinor: String(feeMinor),
            depositMinor: String(a.decision?.depositMinor ?? requiredDeposit(feeMinor, settings.deposit)),
            paymentInstructions: settings.paymentInstructions ?? "",
          };
        }
        const history = (
          await c.query(
            `SELECT m.id,m.channel,m.kind,m.recipient,m.title,m.status,m.error,m.created_at AS "createdAt",NULLIF(u.name,'') AS "sentBy"
             FROM student_messages m LEFT JOIN users u ON u.id=m.sent_by
             WHERE m.school_id=$1 AND m.subject_type=$2 AND m.subject_id=$3 ORDER BY m.created_at DESC LIMIT 10`,
            [s, subject.type, subject.id],
          )
        ).rows;
        return {
          subject,
          institution: await institutionName(c, s),
          mailReady: Boolean(settings.mail?.host && settings.mail?.fromEmail),
          person,
          history,
        };
      });
    },
    async messageCommand(token, s, context, input) {
      if (input?.action === "receipt.link") {
        v.fields(input, ["action", "transactionId"]);
        const transactionId = v.uuid(input.transactionId);
        return within(token, s, context, async (c, actor) => {
          const t = await one(
            c,
            "SELECT id FROM transactions WHERE school_id=$1 AND id=$2 AND direction='in' AND category='fee' AND student_id IS NOT NULL",
            [s, transactionId],
          );
          if (!t) fail(404, "NOT_FOUND");
          const receiptToken = issueToken();
          await c.query(
            "INSERT INTO receipt_links(token_hash,school_id,transaction_id,created_by) VALUES($1,$2,$3,$4)",
            [hashToken(receiptToken), s, transactionId, actor],
          );
          return { token: receiptToken };
        });
      }
      v.fields(input, ["action", "operationId", "subjectType", "subjectId", "channel", "kind", "recipient", "title", "body"]);
      if (input.action !== "send" || !["email", "whatsapp"].includes(input.channel) || !KINDS.includes(input.kind))
        fail(400, "INVALID_INPUT");
      const id = v.uuid(input.operationId),
        body = typeof input.body === "string" ? input.body.trim() : "",
        title = typeof input.title === "string" ? input.title.trim() : "";
      if (!body || body.length > 10000 || title.length > 200) fail(400, "MESSAGE_INVALID_TEXT");
      let recipient;
      if (input.channel === "email") {
        recipient = v.email(input.recipient);
        if (!title) fail(400, "MESSAGE_INVALID_TEXT");
      } else {
        recipient = String(input.recipient ?? "").replace(/[\s()-]/g, "");
        if (!/^\+?\d{9,15}$/.test(recipient)) fail(400, "MESSAGE_INVALID_PHONE");
      }
      // Checked and, for a retried request, answered before anything is sent.
      const prepared = await within(token, s, context, async (c, actor) => {
        const old = await one(c, "SELECT status,error FROM student_messages WHERE school_id=$1 AND id=$2", [s, id]);
        if (old) return { replay: { status: old.status, error: old.error, replayed: true } };
        const subject = await subjectOf(c, s, input.subjectType, input.subjectId);
        const exists =
          subject.type === "student"
            ? await one(c, "SELECT 1 FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2 AND NOT deleted", [s, subject.id])
            : await one(c, "SELECT 1 FROM student_applications WHERE school_id=$1 AND id=$2", [s, subject.id]);
        if (!exists) fail(404, "NOT_FOUND");
        return { subject, actor };
      });
      if (prepared.replay) return prepared.replay;
      // Email goes out now, outside any transaction; WhatsApp was opened by the sender's browser.
      const outcome =
        input.channel === "email"
          ? await mailer.sendNow(s, { to: recipient, subject: title, body })
          : { ok: true };
      const status = input.channel === "whatsapp" ? "opened" : outcome.ok ? "sent" : "failed";
      await within(token, s, context, (c) =>
        c.query(
          "INSERT INTO student_messages(school_id,id,subject_type,subject_id,channel,kind,recipient,title,body,status,error,sent_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING",
          [s, id, prepared.subject.type, prepared.subject.id, input.channel, input.kind, recipient, title, body, status, outcome.error ?? null, prepared.actor],
        ),
      );
      return {
        status,
        ...(outcome.ok ? {} : { error: outcome.unconfigured ? "MAIL_NOT_CONFIGURED" : "MAIL_SEND_FAILED", detail: outcome.error }),
      };
    },
    // Public: the receipt behind a link, for the payer to view, print or download.
    publicReceipt(receiptToken, tenantId = null) {
      if (!tokenPattern.test(String(receiptToken ?? ""))) fail(404, "NOT_FOUND");
      return transaction(pool, async (c) => {
        const link = await one(c, "SELECT school_id,transaction_id FROM receipt_links WHERE token_hash=$1", [hashToken(receiptToken)]);
        // On a school's own address only that school's receipts open.
        if (!link || (tenantId && link.school_id !== tenantId)) fail(404, "NOT_FOUND");
        const s = link.school_id;
        const t = await one(
          c,
          `SELECT t.number,t.amount_minor::text AS "amountMinor",t.occurred_on::text AS "paidOn",t.payment_method AS "paymentMethod",
             t.reference,t.description,t.status,t.student_id,COALESCE(p.number,t.number) AS "receiptNumber"
           FROM transactions t LEFT JOIN finance_payments p ON p.school_id=t.school_id AND t.source='finance-payment' AND p.id=t.source_id
           WHERE t.school_id=$1 AND t.id=$2`,
          [s, link.transaction_id],
        );
        if (!t) fail(404, "NOT_FOUND");
        const student = await studentSummary(c, s, t.student_id);
        return {
          institution: await institutionName(c, s),
          receipt: {
            number: t.receiptNumber,
            amountMinor: t.amountMinor,
            paidOn: t.paidOn,
            paymentMethod: t.paymentMethod,
            reference: t.reference,
            description: t.description,
            cancelled: t.status !== "completed",
          },
          student: { name: student.name, admissionNumber: student.admissionNumber, course: student.course },
          balanceMinor: student.balanceMinor,
        };
      });
    },
  };
}

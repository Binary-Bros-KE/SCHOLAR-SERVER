import { randomUUID } from "node:crypto";
import { transaction } from "./database.js";
import { authorizeWebRoles, WEB_CONTEXT } from "./web-context.js";
import { studentFees, FEE_BALANCES } from "./fees.js";
import { notifyUsers, studentUsers } from "./notifications.js";
import { hashToken, issueToken } from "./security.js";
import { requiredDeposit } from "./domain/admission-settings.js";
import { loadAdmissionSettings } from "./application-mail.js";
import { fail } from "./errors.js";
import * as v from "./validation.js";

// Staff message one student, applicant or graduate: by email through the institution's own mail
// server, or by WhatsApp opened on the sender's computer (recorded, not sent from here). The
// message is written in the browser from the details returned by messageContext, and can be
// edited before sending. Fee receipts can be shared as a public link. A message to a student
// can also go to their app (the bell, pushed to their devices), where their Messages page keeps
// it. Communications sends one message to many students: email is queued for the mail sender.
const SENDERS = ["super_admin", "registrar", "accountant", "academic_admin"];
const KINDS = ["acknowledgement", "admission", "reminder", "statement", "receipt", "custom"];
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
// The heading a student sees in the app when a message has no subject (WhatsApp has none).
const APP_TITLES = {
  acknowledgement: "Application received",
  admission: "Admission confirmed",
  reminder: "Payment reminder",
  statement: "Your fee statement",
  receipt: "Payment received",
  custom: "Message from your school",
};
const money = (minor) =>
  "KES " + (Number(minor) / 100).toLocaleString("en-KE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Fills {firstName}, {name}, {admissionNumber}, {course}, {balance} and {school} for one student.
const personalise = (text, x) =>
  text.replace(/\{(firstName|name|admissionNumber|course|balance|school)\}/g, (_, k) => String(x[k] ?? ""));
async function appNotice(c, s, studentId, title, body) {
  const users = await studentUsers(c, s, [studentId]);
  if (users.length)
    await notifyUsers(c, s, users, { kind: "message", title, body: body.replace(/\s+/g, " ").slice(0, 180), page: "Messages" });
  return users.length > 0;
}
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
  const student = (token, s, context, work) =>
    withSchool(
      token,
      s,
      false,
      async (c, user) => {
        if (!context?.[WEB_CONTEXT] || context.legacy || context.workspace !== "student") fail(403, "FORBIDDEN");
        if (!(await one(c, "SELECT 1 FROM browser_sessions WHERE token_hash=$1", [hashToken(token)]))) fail(401, "UNAUTHORIZED");
        const a = await one(c, "SELECT role,scope_ids FROM workspace_assignments WHERE school_id=$1 AND user_id=$2 AND workspace='student'", [s, user.user_id]);
        if (!a || a.role !== "student" || a.scope_ids.length !== 1) fail(403, "WORKSPACE_FORBIDDEN");
        return work(c, a.scope_ids[0]);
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
  // One message to many students, personalised for each. Email rows wait for the mail sender;
  // app copies are written (and pushed) at once. A retried request returns the same batch.
  async function bulkSend(token, s, context, input) {
    v.fields(input, ["action", "operationId", "studentIds", "email", "app", "title", "body", "audience"]);
    const id = v.uuid(input.operationId),
      title = typeof input.title === "string" ? input.title.trim() : "",
      body = typeof input.body === "string" ? input.body.trim() : "";
    if (typeof input.email !== "boolean" || typeof input.app !== "boolean" || (!input.email && !input.app)) fail(400, "MESSAGE_NO_CHANNEL");
    if (!title || title.length > 200 || !body || body.length > 10000) fail(400, "MESSAGE_INVALID_TEXT");
    if (!Array.isArray(input.studentIds) || !input.studentIds.length || input.studentIds.length > 5000) fail(400, "MESSAGE_NO_RECIPIENTS");
    const ids = [...new Set(input.studentIds.map((x) => v.uuid(x)))];
    const audience = input.audience && typeof input.audience === "object" && !Array.isArray(input.audience) ? input.audience : {};
    const label = typeof audience.label === "string" ? audience.label.slice(0, 200) : "";
    const result = await within(token, s, context, async (c, actor) => {
      const old = await one(c, "SELECT total FROM message_batches WHERE school_id=$1 AND id=$2", [s, id]);
      if (old) return { batchId: id, total: old.total, replayed: true };
      const school = await institutionName(c, s);
      const rows = (await c.query(`WITH ${FEE_BALANCES} SELECT id,name,email,"admissionNumber",course,"balanceMinor" FROM rows_ WHERE id=ANY($2::uuid[])`, [s, ids])).rows;
      if (rows.length !== ids.length) fail(404, "NOT_FOUND");
      const logins = new Map(
        (
          await c.query("SELECT scope_ids[1] AS student,user_id FROM workspace_assignments WHERE school_id=$1 AND workspace='student' AND scope_ids[1]=ANY($2::uuid[])", [s, ids])
        ).rows.map((r) => [r.student, r.user_id]),
      );
      await c.query("INSERT INTO message_batches(school_id,id,title,body,email,app,audience,total,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)", [
        s,
        id,
        title,
        body,
        input.email,
        input.app,
        { label },
        rows.length,
        actor,
      ]);
      const counts = { queued: 0, app: 0, skipped: 0 };
      for (const r of rows) {
        const x = { firstName: r.name.split(" ")[0], name: r.name, admissionNumber: r.admissionNumber ?? "", course: r.course ?? "", balance: money(r.balanceMinor), school };
        const t = personalise(title, x).slice(0, 200),
          b = personalise(body, x).slice(0, 10000);
        const email = input.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.email ?? ""),
          user = input.app ? logins.get(r.id) : null;
        if (user) await notifyUsers(c, s, [user], { kind: "message", title: t, body: b.replace(/\s+/g, " ").slice(0, 180), page: "Messages" });
        const status = email ? "queued" : user ? "sent" : "failed";
        counts[email ? "queued" : user ? "app" : "skipped"]++;
        await c.query(
          "INSERT INTO student_messages(school_id,id,subject_type,subject_id,channel,kind,recipient,title,body,status,error,sent_by,in_app,batch_id,next_attempt_at) VALUES($1,$2,'student',$3,$4,'custom',$5,$6,$7,$8,$9,$10,$11,$12,now())",
          [s, randomUUID(), r.id, email ? "email" : "app", email ? r.email : "", t, b, status, status === "failed" ? "NO_EMAIL_OR_APP" : null, actor, Boolean(user), id],
        );
      }
      return { batchId: id, total: rows.length, ...counts };
    });
    if (!result.replayed && result.queued) mailer.kick();
    return result;
  }
  return {
    // Everyone a bulk message can go to: admitted students with their course, cohort and balance.
    messageAudience(token, s, context) {
      return within(token, s, context, async (c) => {
        const rows = (
          await c.query(
            `WITH ${FEE_BALANCES} SELECT o.id,o.name,o."admissionNumber",o.course,o.cohort,o.active,o."balanceMinor",
               o.email IS NOT NULL AND o.email<>'' AS "hasEmail",
               EXISTS (SELECT 1 FROM workspace_assignments a WHERE a.school_id=$1 AND a.workspace='student' AND a.scope_ids[1]=o.id) AS "hasApp"
             FROM rows_ o WHERE NOT EXISTS (SELECT 1 FROM graduations g WHERE g.school_id=$1 AND g.student_id=o.id AND g.status='graduated')
             ORDER BY lower(o.name) LIMIT 5000`,
            [s],
          )
        ).rows;
        const { settings } = await loadAdmissionSettings(c, s);
        return {
          institution: await institutionName(c, s),
          students: rows,
          mailReady: Boolean(settings.mail?.host && settings.mail?.fromEmail),
        };
      });
    },
    // Bulk sends with how many were delivered, still waiting, or could not be sent.
    messageBatches(token, s, context) {
      return within(token, s, context, async (c) => ({
        rows: (
          await c.query(
            `SELECT b.id,b.title,b.email,b.app,b.audience->>'label' AS audience,b.total,b.created_at AS "createdAt",NULLIF(u.name,'') AS "sentBy",
               count(*) FILTER (WHERE m.channel='email' AND m.status='sent')::int AS "emailSent",
               count(*) FILTER (WHERE m.channel='email' AND m.status='queued')::int AS "emailQueued",
               count(*) FILTER (WHERE m.channel='email' AND m.status='failed')::int AS "emailFailed",
               count(*) FILTER (WHERE m.in_app)::int AS "appSent",
               count(*) FILTER (WHERE m.status='failed' AND m.channel='app')::int AS skipped,
               (array_agg(m.error) FILTER (WHERE m.channel='email' AND m.status='failed'))[1] AS "lastError"
             FROM message_batches b LEFT JOIN users u ON u.id=b.created_by
             LEFT JOIN student_messages m ON m.school_id=b.school_id AND m.batch_id=b.id
             WHERE b.school_id=$1 GROUP BY b.school_id,b.id,u.name ORDER BY b.created_at DESC LIMIT 30`,
            [s],
          )
        ).rows,
      }));
    },
    // The signed-in student's own app messages, newest first; opening one marks it read.
    myMessages(token, s, context) {
      return student(token, s, context, async (c, studentId) => ({
        institution: await institutionName(c, s),
        rows: (
          await c.query(
            `SELECT id,title,body,kind,created_at AS "createdAt",read_at AS "readAt" FROM student_messages
             WHERE school_id=$1 AND subject_type='student' AND subject_id=$2 AND in_app ORDER BY created_at DESC LIMIT 200`,
            [s, studentId],
          )
        ).rows,
      }));
    },
    myMessageRead(token, s, context, input) {
      v.fields(input, ["id"]);
      const id = v.uuid(input.id);
      return student(token, s, context, async (c, studentId) => {
        await c.query(
          "UPDATE student_messages SET read_at=COALESCE(read_at,now()) WHERE school_id=$1 AND id=$2 AND subject_type='student' AND subject_id=$3 AND in_app",
          [s, id, studentId],
        );
        return { ok: true };
      });
    },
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
          appReady: subject.type === "student" && (await studentUsers(c, s, [subject.id])).length > 0,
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
      if (input?.action === "bulk.send") return bulkSend(token, s, context, input);
      v.fields(
        input,
        ["action", "operationId", "subjectType", "subjectId", "channel", "kind", "recipient", "title", "body", "push"],
        ["action", "operationId", "subjectType", "subjectId", "channel", "kind", "recipient", "title", "body"],
      );
      if (input.push !== undefined && typeof input.push !== "boolean") fail(400, "INVALID_INPUT");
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
        const old = await one(c, "SELECT status,error,in_app FROM student_messages WHERE school_id=$1 AND id=$2", [s, id]);
        if (old) return { replay: { status: old.status, error: old.error, app: old.in_app, replayed: true } };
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
      // Only students have an app login; the app copy goes out even if the email failed.
      const app = await within(token, s, context, async (c) => {
        const app =
          input.push === true && prepared.subject.type === "student"
            ? await appNotice(c, s, prepared.subject.id, title || APP_TITLES[input.kind], body)
            : false;
        await c.query(
          "INSERT INTO student_messages(school_id,id,subject_type,subject_id,channel,kind,recipient,title,body,status,error,sent_by,in_app) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT DO NOTHING",
          [s, id, prepared.subject.type, prepared.subject.id, input.channel, input.kind, recipient, title || (app ? APP_TITLES[input.kind] : ""), body, status, outcome.error ?? null, prepared.actor, app],
        );
        return app;
      });
      return {
        status,
        app,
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

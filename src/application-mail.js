import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import nodemailer from "nodemailer";
import { transaction } from "./database.js";
import { seal, unseal } from "./account-crypto.js";
import { DEFAULT_ADMISSION_SETTINGS } from "./domain/admission-settings.js";
import { fail } from "./errors.js";

const kes = (minor) =>
  "KSh " +
  (minor / 100).toLocaleString("en-KE", {
    minimumFractionDigits: minor % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  });
const sealPurpose = (schoolId) => "mail-password:" + schoolId;
export const sealMailPassword = (key, schoolId, password) =>
  seal(key, sealPurpose(schoolId), { password });

export async function loadAdmissionSettings(c, s) {
  const row = (
    await c.query(
      "SELECT version,payload,mail_password_sealed FROM institution_admission_settings WHERE school_id=$1",
      [s],
    )
  ).rows[0];
  return row
    ? { version: row.version, settings: row.payload, sealed: row.mail_password_sealed }
    : { version: 0, settings: DEFAULT_ADMISSION_SETTINGS, sealed: null };
}

// Plain-text emails to applicants, in the institution's voice.
export function applicationEmail(kind, x) {
  const signoff = `\n\nKind regards,\n${x.school} Admissions`;
  if (kind === "acknowledged") {
    const pay = x.depositMinor
      ? `To secure your place, please pay an admission deposit of ${kes(x.depositMinor)}` +
        (x.deposit.type === "percent"
          ? ` (${x.deposit.value / 100}% of the course fee of ${kes(x.feeMinor)}).`
          : ".") +
        (x.paymentInstructions ? `\n\n${x.paymentInstructions}` : "") +
        "\n\nOnce your deposit is received, we will confirm your admission."
      : "Our admissions team will contact you about the next steps.";
    return {
      subject: `Application received – ${x.school}`,
      body:
        `Dear ${x.firstName},\n\nThank you for applying to study ${x.course} at ${x.school}. ` +
        `We have received your application and it is now being processed.\n\n` +
        `Your application reference: ${x.reference}\n\n${pay}` +
        signoff,
    };
  }
  return {
    subject: `Your application to ${x.school}`,
    body:
      `Dear ${x.firstName},\n\nThank you for your interest in studying ${x.course} at ${x.school}. ` +
      `After careful review, we are unable to offer you admission at this time.\n\n` +
      `Reason: ${x.reason}\n\nIf you have any questions, please reply to this email.` +
      signoff,
  };
}

const PRIVATE = [
  /^0\./, /^10\./, /^127\./, /^169\.254\./, /^172\.(1[6-9]|2\d|3[01])\./, /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, /^::1?$/, /^f[cd]/i, /^fe80:/i, /^::ffff:/i,
];
// Tenants choose the mail server, so in production it must be a public address on a mail port;
// the connection goes to the checked address, so DNS cannot be switched afterwards.
export async function mailTarget(host, port, production) {
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addresses.length) fail(400, "MAIL_HOST_UNREACHABLE");
  if (production) {
    if (![25, 465, 587, 2525].includes(port)) fail(400, "MAIL_PORT_NOT_ALLOWED");
    if (addresses.some(({ address }) => PRIVATE.some((p) => p.test(address))))
      fail(400, "MAIL_HOST_NOT_ALLOWED");
  }
  return addresses[0].address;
}

export function createApplicationMailer(pool, { securityKey, production = false }) {
  async function send(schoolId, settings, sealed, message) {
    const m = settings.mail;
    if (!m.host || !m.fromEmail) fail(409, "MAIL_NOT_CONFIGURED");
    const password = sealed ? unseal(securityKey, sealPurpose(schoolId), sealed).password : "";
    const transport = nodemailer.createTransport({
      host: await mailTarget(m.host, m.port, production),
      port: m.port,
      secure: m.security === "tls",
      requireTLS: m.security === "starttls",
      ignoreTLS: m.security === "none",
      tls: { servername: m.host },
      auth: m.username ? { user: m.username, pass: password } : undefined,
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
    });
    try {
      await transport.sendMail({
        from: { name: m.fromName || m.fromEmail, address: m.fromEmail },
        to: message.to,
        subject: message.subject,
        text: message.body,
      });
    } finally {
      transport.close();
    }
  }
  const brief = (error) =>
    String(error?.code === "MAIL_NOT_CONFIGURED" ? "MAIL_NOT_CONFIGURED" : error?.response || error?.message || error)
      .replace(/\s+/g, " ")
      .slice(0, 300);
  // Claims due emails with a lease, sends them outside the transaction, then records the outcome.
  async function deliverDue(limit = 10) {
    const due = await transaction(pool, async (c) => {
      const rows = (
        await c.query(
          "SELECT school_id,id,recipient,subject,body,attempts FROM application_emails WHERE status='queued' AND next_attempt_at<=now() ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED",
          [limit],
        )
      ).rows;
      for (const r of rows)
        await c.query(
          "UPDATE application_emails SET next_attempt_at=now()+interval '10 minutes' WHERE school_id=$1 AND id=$2",
          [r.school_id, r.id],
        );
      return rows;
    });
    const settings = new Map();
    for (const e of due) {
      if (!settings.has(e.school_id))
        settings.set(e.school_id, await loadAdmissionSettings(pool, e.school_id));
      const { settings: s, sealed } = settings.get(e.school_id);
      try {
        await send(e.school_id, s, sealed, { to: e.recipient, subject: e.subject, body: e.body });
        await pool.query(
          "UPDATE application_emails SET status='sent',sent_at=now(),attempts=attempts+1,last_error=NULL WHERE school_id=$1 AND id=$2",
          [e.school_id, e.id],
        );
      } catch (error) {
        const unconfigured = error?.code === "MAIL_NOT_CONFIGURED";
        // Unconfigured mail waits until settings are saved; other failures back off, then stop.
        await pool.query(
          unconfigured
            ? "UPDATE application_emails SET last_error=$3,next_attempt_at=now()+interval '1 day' WHERE school_id=$1 AND id=$2"
            : "UPDATE application_emails SET attempts=attempts+1,last_error=$3,status=CASE WHEN attempts+1>=6 THEN 'failed' ELSE 'queued' END,next_attempt_at=now()+make_interval(mins=>power(2,attempts+1)::int) WHERE school_id=$1 AND id=$2",
          [e.school_id, e.id, brief(error)],
        );
      }
    }
    return due.length;
  }
  // Password recovery codes for institution staff and students, sent through the mail settings of
  // an institution the person belongs to. Platform operators have no institution; theirs stay in
  // the outbox for the operator tools. The code is unsealed only to send it.
  async function deliverRecovery(limit = 10) {
    const due = await transaction(pool, async (c) => {
      const rows = (
        await c.query(
          "SELECT id,recipient,payload_encrypted,expires_at FROM account_outbox WHERE kind='password-recovery' AND sent_at IS NULL AND attempts<5 AND expires_at>now() ORDER BY created_at LIMIT $1 FOR UPDATE SKIP LOCKED",
          [limit],
        )
      ).rows;
      for (const r of rows) await c.query("UPDATE account_outbox SET attempts=attempts+1 WHERE id=$1", [r.id]);
      return rows;
    });
    for (const r of due) {
      const schools = (
        await pool.query(
          "SELECT m.school_id,s.name FROM users u JOIN memberships m ON m.user_id=u.id JOIN schools s ON s.id=m.school_id WHERE u.email=$1 AND m.active AND s.status='active' ORDER BY m.created_at NULLS LAST",
          [r.recipient],
        )
      ).rows;
      let sent = false,
        error = schools.length ? "MAIL_NOT_CONFIGURED" : "NO_INSTITUTION";
      for (const school of schools) {
        const { settings, sealed } = await loadAdmissionSettings(pool, school.school_id);
        if (!settings.mail?.host || !settings.mail?.fromEmail) continue;
        try {
          const { token } = unseal(securityKey, "outbox:" + r.id, r.payload_encrypted);
          await send(school.school_id, settings, sealed, {
            to: r.recipient,
            subject: `Reset your password – ${school.name}`,
            body:
              `Someone asked to reset the password for ${r.recipient}.

` +
              `Your recovery code is:

${token}

` +
              `On the sign-in page, choose "Forgot password?", then "Already have a recovery code?", and paste this code with your new password. ` +
              `The code works once and expires at ${new Date(r.expires_at).toLocaleTimeString("en-KE", { timeZone: "Africa/Nairobi", hour: "2-digit", minute: "2-digit" })} (Nairobi time).

` +
              `If you did not ask for this, ignore this email; your password stays the same.

${school.name}`,
          });
          sent = true;
          break;
        } catch (e) {
          error = brief(e);
        }
      }
      await pool.query(sent ? "UPDATE account_outbox SET sent_at=now(),last_error=NULL WHERE id=$1" : "UPDATE account_outbox SET last_error=$2 WHERE id=$1", sent ? [r.id] : [r.id, error]);
    }
    return due.length;
  }
  // Bulk messages from Communications: each queued email is claimed with a lease, sent, and
  // marked sent or failed. Unconfigured mail fails at once so the sender sees it; other errors
  // are retried a few times.
  async function deliverMessages(limit = 10) {
    const due = await transaction(pool, async (c) => {
      const rows = (
        await c.query(
          "SELECT school_id,id,recipient,title,body,attempts FROM student_messages WHERE status='queued' AND channel='email' AND next_attempt_at<=now() ORDER BY next_attempt_at LIMIT $1 FOR UPDATE SKIP LOCKED",
          [limit],
        )
      ).rows;
      for (const r of rows)
        await c.query("UPDATE student_messages SET next_attempt_at=now()+interval '10 minutes' WHERE school_id=$1 AND id=$2", [r.school_id, r.id]);
      return rows;
    });
    const settings = new Map();
    for (const m of due) {
      if (!settings.has(m.school_id)) settings.set(m.school_id, await loadAdmissionSettings(pool, m.school_id));
      const { settings: s, sealed } = settings.get(m.school_id);
      try {
        await send(m.school_id, s, sealed, { to: m.recipient, subject: m.title, body: m.body });
        await pool.query("UPDATE student_messages SET status='sent',attempts=attempts+1,error=NULL WHERE school_id=$1 AND id=$2", [m.school_id, m.id]);
      } catch (error) {
        const final = error?.code === "MAIL_NOT_CONFIGURED" || m.attempts + 1 >= 3;
        await pool.query(
          "UPDATE student_messages SET attempts=attempts+1,error=$3,status=CASE WHEN $4 THEN 'failed' ELSE 'queued' END,next_attempt_at=now()+make_interval(mins=>power(2,attempts+1)::int) WHERE school_id=$1 AND id=$2",
          [m.school_id, m.id, brief(error), final],
        );
      }
    }
    return due.length;
  }
  let timer,
    current = null;
  function tick() {
    current ??= (async () => {
      try {
        while ((await deliverRecovery()) === 10);
        while ((await deliverDue()) === 10);
        while ((await deliverMessages()) === 10);
      } catch (error) {
        console.error("Application email delivery failed", { message: brief(error) });
      } finally {
        current = null;
      }
    })();
    return current;
  }
  return {
    deliverDue,
    deliverMessages,
    deliverRecovery,
    // Sends one message right away (staff messaging) and reports the outcome instead of queueing.
    async sendNow(schoolId, message) {
      try {
        const { settings, sealed } = await loadAdmissionSettings(pool, schoolId);
        await send(schoolId, settings, sealed, message);
        return { ok: true };
      } catch (error) {
        return { ok: false, unconfigured: error?.code === "MAIL_NOT_CONFIGURED", error: brief(error) };
      }
    },
    // Waits for any delivery in progress, then sends whatever is due (used by tests and tooling).
    async flush() {
      await new Promise((resolve) => setImmediate(resolve));
      await current;
      await tick();
    },
    // Sends soon after a decision instead of waiting for the next interval.
    kick() {
      setImmediate(() => void tick());
    },
    start(intervalMs = 15000) {
      timer = setInterval(() => void tick(), intervalMs);
      timer.unref();
      void tick();
    },
    stop() {
      clearInterval(timer);
    },
    // Reports the mail server's own error, so the institution can fix its settings.
    async sendTest(schoolId, settings, sealed, to) {
      try {
        await send(schoolId, settings, sealed, {
          to,
          subject: "School Desk test email",
          body: "This is a test email from School Desk. Your institution's email settings are working.",
        });
        return { sent: true };
      } catch (error) {
        if (error?.status) throw error;
        return { sent: false, error: brief(error) };
      }
    },
  };
}

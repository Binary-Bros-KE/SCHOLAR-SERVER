import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { admissionDay } from "../src/domain/admissions.js";

// A minimal SMTP server that records each message it accepts.
function fakeSmtp() {
  const messages = [];
  const server = createServer((socket) => {
    let data = false,
      buffer = "",
      raw = "";
    socket.write("220 fake ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (let i; (i = buffer.indexOf("\r\n")) >= 0; ) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (data) {
          if (line === ".") {
            data = false;
            messages.push(raw.replace(/=\n/g, ""));
            raw = "";
            socket.write("250 OK\r\n");
          } else raw += line + "\n";
          continue;
        }
        const command = line.slice(0, 4).toUpperCase();
        if (command === "EHLO" || command === "HELO") socket.write("250 fake\r\n");
        else if (command === "DATA") {
          data = true;
          socket.write("354 go ahead\r\n");
        } else if (command === "QUIT") {
          socket.write("221 bye\r\n");
          socket.end();
        } else socket.write("250 OK\r\n");
      }
    });
  });
  return { server, messages };
}

test("messages: contact details, email and WhatsApp to a student, public receipt links", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const service = createService(pool),
    password = "Scholar messages fixture password!";
  const a = await service.provision({ schoolName: "Messages A", email: "a@messages.test", name: "Owner A", password });
  const b = await service.provision({ schoolName: "Messages B", email: "b@messages.test", name: "Owner B", password });
  const smtp = fakeSmtp();
  await new Promise((r) => smtp.server.listen(0, "127.0.0.1", r));
  cleanup.push(() => new Promise((r) => smtp.server.close(r)));
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + socket.address().port;
  await new Promise((r) => socket.close(r));
  const server = createApp({ service, webOnly: true, webOrigin: origin, authLimit: 100 });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  const base = "http://127.0.0.1:" + server.address().port;
  async function login(email, pass = password) {
    const r = await fetch(base + "/web/auth/login", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: pass }),
    });
    assert.equal(r.status, 200, email);
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const session = await (await fetch(base + "/web/session", { headers: { Cookie: cookie } })).json();
    return { cookie, csrf: session.csrfToken };
  }
  const owner = await login("a@messages.test"),
    other = await login("b@messages.test");
  function api(path, body, auth = owner, school = a.schoolId, extra = {}) {
    const q = new URLSearchParams({ schoolId: school, legacy: "true", workspace: "admin", ...extra });
    return fetch(base + "/web" + path + "?" + q, {
      method: body ? "POST" : "GET",
      headers: { Origin: origin, Cookie: auth.cookie, "Content-Type": "application/json", "X-Scholar-CSRF": auth.csrf },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  async function ok(pending) {
    const r = await pending;
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  }
  async function refused(pending, status, error) {
    const r = await pending;
    assert.equal(r.status, status, await r.clone().text());
    if (error) assert.equal((await r.json()).error, error);
  }

  const profile = await ok(api("/institution"));
  await ok(api("/institution/commands", { operationId: randomUUID(), version: profile.version, profile: { ...profile.profile, abbreviation: "MSG" } }));
  const courseId = randomUUID();
  await ok(
    api("/courses/commands", {
      operationId: randomUUID(),
      action: "course.create",
      subjectId: courseId,
      version: 0,
      input: { name: "Professional Barista Course", description: "", duration: "5 weeks", feeMinor: 3500000, color: "brown", exams: [{ id: randomUUID(), name: "Theory", weight: 100 }] },
    }),
  );
  const cash = (await ok(api("/payment-methods"))).rows.find((m) => m.name === "Cash").id;
  const student = await ok(
    api("/student-admissions/commands", {
      operationId: randomUUID(),
      admission: {
        courseId,
        cohortId: null,
        admissionDate: admissionDay(),
        cohortStartDate: "",
        upfrontFeeMinor: 1000000,
        paymentMethod: cash,
        transactionCode: "",
        firstName: "Wanjiru",
        lastName: "Kamau",
        gender: "female",
        birthDate: "2001-04-12",
        religion: "",
        nationality: "Kenyan",
        email: "wanjiru@messages.test",
        phone: "0712345678",
        nationalId: "ID100001",
        emergencyContact: { firstName: "Mary", lastName: "W", relation: "Mother", phone: "0722000111" },
      },
    }),
  );
  const context = () => ok(api("/messages/context", null, owner, a.schoolId, { type: "student", id: student.studentId }));
  const send = (patch) =>
    api("/messages/commands", {
      action: "send",
      operationId: randomUUID(),
      subjectType: "student",
      subjectId: student.studentId,
      channel: "email",
      kind: "statement",
      recipient: "wanjiru@messages.test",
      title: "Your fee balance",
      body: "Dear Wanjiru, your balance is KSh 25,000.",
      ...patch,
    });

  await t.test("the context has the student's contacts, balance and receipts, for their own school only", async () => {
    const c = await context();
    assert.equal(c.person.name, "Wanjiru Kamau");
    assert.equal(c.person.email, "wanjiru@messages.test");
    assert.equal(c.person.phone, "0712345678");
    assert.equal(c.person.balanceMinor, "2500000");
    assert.equal(c.person.payments.length, 1);
    assert.equal(c.mailReady, false);
    assert.equal(c.institution, "Messages A");
    await refused(api("/messages/context", null, other, b.schoolId, { type: "student", id: student.studentId }), 404);
    await refused(api("/messages/context", null, other, a.schoolId, { type: "student", id: student.studentId }), 403);
  });

  await t.test("email reports failure until mail is set up, then sends; a retry is not sent twice", async () => {
    const failed = await ok(send());
    assert.equal(failed.status, "failed");
    assert.equal(failed.error, "MAIL_NOT_CONFIGURED");
    const current = await ok(api("/admission-settings"));
    await ok(
      api("/admission-settings/commands", {
        version: current.version,
        settings: { ...current.settings, mail: { host: "127.0.0.1", port: smtp.server.address().port, security: "none", username: "", fromName: "Messages A", fromEmail: "office@messages.test" } },
      }),
    );
    const operationId = randomUUID();
    assert.deepEqual(await ok(send({ operationId })), { status: "sent", app: false });
    assert.equal(smtp.messages.length, 1);
    assert.match(smtp.messages[0], /your balance is KSh 25,000/);
    assert.match(smtp.messages[0], /Subject: Your fee balance/);
    assert.equal((await ok(send({ operationId }))).replayed, true);
    assert.equal(smtp.messages.length, 1);
    await refused(send({ recipient: "not-an-email" }), 400);
    await refused(send({ body: "  " }), 400, "MESSAGE_INVALID_TEXT");
  });

  await t.test("WhatsApp is recorded as opened; the history lists every message", async () => {
    assert.equal((await ok(send({ channel: "whatsapp", recipient: "254712345678", title: "" }))).status, "opened");
    await refused(send({ channel: "whatsapp", recipient: "12" }), 400, "MESSAGE_INVALID_PHONE");
    const c = await context();
    assert.deepEqual(c.history.map((h) => h.status), ["opened", "sent", "failed"]);
    assert.equal(c.mailReady, true);
  });

  await t.test("a receipt link opens the receipt and its PDF without signing in", async () => {
    const [payment] = (await context()).person.payments;
    await refused(api("/messages/commands", { action: "receipt.link", transactionId: payment.transactionId }, other, b.schoolId), 404);
    const { token } = await ok(api("/messages/commands", { action: "receipt.link", transactionId: payment.transactionId }));
    const receipt = await ok(fetch(base + "/web/public/receipts?" + new URLSearchParams({ token })));
    assert.equal(receipt.institution, "Messages A");
    assert.equal(receipt.receipt.amountMinor, "1000000");
    assert.equal(receipt.receipt.cancelled, false);
    assert.equal(receipt.student.name, "Wanjiru Kamau");
    assert.equal(receipt.balanceMinor, "2500000");
    const pdf = await fetch(base + "/web/public/receipts/pdf?" + new URLSearchParams({ token, download: "1" }));
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get("content-type"), "application/pdf");
    assert.match(pdf.headers.get("content-disposition"), /^attachment; filename="receipt-[A-Za-z0-9-]+\.pdf"$/);
    const bytes = Buffer.from(await pdf.arrayBuffer()).toString("latin1");
    assert.ok(bytes.startsWith("%PDF-1.4") && bytes.trimEnd().endsWith("%%EOF"));
    assert.match(bytes, /\(Wanjiru Kamau\) Tj/);
    assert.match(bytes, /\(KES 10,000\.00\) Tj/);
    await refused(fetch(base + "/web/public/receipts?" + new URLSearchParams({ token: "x".repeat(43) })), 404);
    await refused(fetch(base + "/web/public/receipts?token=short"), 404);
  });

  // The student signs in with their email and phone number (set at admission).
  const pupil = await login("wanjiru@messages.test", "0712345678");
  const mine = (path, body) => api(path, body, pupil, a.schoolId, { workspace: "student", legacy: "false" });

  await t.test("a message can also go to the student's app, where their Messages page keeps it", async () => {
    assert.equal((await context()).appReady, true);
    const sent = await ok(send({ channel: "whatsapp", recipient: "254712345678", title: "", kind: "reminder", body: "Please pay the balance.", push: true }));
    assert.deepEqual([sent.status, sent.app], ["opened", true]);
    const inbox = await ok(mine("/my-messages"));
    assert.equal(inbox.rows.length, 1);
    assert.equal(inbox.rows[0].title, "Payment reminder");
    assert.equal(inbox.rows[0].body, "Please pay the balance.");
    assert.equal(inbox.rows[0].readAt, null);
    const bell = await ok(mine("/notifications"));
    assert.equal(bell.rows[0].page, "Messages");
    await ok(mine("/my-messages/read", { id: inbox.rows[0].id }));
    assert.notEqual((await ok(mine("/my-messages"))).rows[0].readAt, null);
    // Messages sent without the app option stay out of the student's page.
    await ok(send({ channel: "whatsapp", recipient: "254712345678", title: "" }));
    assert.equal((await ok(mine("/my-messages"))).rows.length, 1);
    await refused(api("/messages/audience", null, pupil, a.schoolId, { workspace: "student", legacy: "false" }), 403);
  });

  await t.test("a bulk message is personalised, emailed by the sender in the background and sent to the app", async () => {
    const second = await ok(
      api("/student-admissions/commands", {
        operationId: randomUUID(),
        admission: {
          courseId,
          cohortId: null,
          admissionDate: admissionDay(),
          cohortStartDate: "",
          upfrontFeeMinor: 0,
          paymentMethod: cash,
          transactionCode: "",
          firstName: "Otieno",
          lastName: "Ouma",
          gender: "male",
          birthDate: "2000-02-02",
          religion: "",
          nationality: "Kenyan",
          email: "otieno@messages.test",
          phone: "0712345679",
          nationalId: "ID100002",
          emergencyContact: { firstName: "Jane", lastName: "O", relation: "Mother", phone: "0722000112" },
        },
      }),
    );
    const audience = await ok(api("/messages/audience"));
    assert.deepEqual(audience.students.map((x) => x.name).sort(), ["Otieno Ouma", "Wanjiru Kamau"]);
    assert.ok(audience.students.every((x) => x.hasEmail && x.hasApp));
    assert.equal(audience.students.find((x) => x.name === "Otieno Ouma").balanceMinor, "3500000");
    const before = smtp.messages.length;
    const bulk = (patch) =>
      api("/messages/commands", {
        action: "bulk.send",
        operationId: randomUUID(),
        studentIds: [student.studentId, second.studentId],
        email: true,
        app: true,
        title: "Fees for {firstName}",
        body: "Dear {firstName}, your balance at {school} is {balance}.",
        audience: { label: "All active students" },
        ...patch,
      });
    const operationId = randomUUID();
    const result = await ok(bulk({ operationId }));
    assert.deepEqual([result.total, result.queued], [2, 2]);
    assert.equal((await ok(bulk({ operationId }))).replayed, true);
    await service.applicationMailer.flush();
    const mails = smtp.messages.slice(before);
    assert.equal(mails.length, 2);
    assert.ok(mails.some((m) => /Dear Otieno, your balance at Messages A is KES 35,000\.00\./.test(m)));
    assert.ok(mails.some((m) => /Subject: Fees for Wanjiru/.test(m)));
    const [batch] = (await ok(api("/messages/batches"))).rows;
    assert.deepEqual([batch.total, batch.emailSent, batch.emailQueued, batch.appSent, batch.audience], [2, 2, 0, 2, "All active students"]);
    assert.equal((await ok(mine("/my-messages"))).rows[0].title, "Fees for Wanjiru");
    await refused(bulk({ email: false, app: false }), 400, "MESSAGE_NO_CHANNEL");
    await refused(bulk({ studentIds: [] }), 400, "MESSAGE_NO_RECIPIENTS");
    await refused(bulk({ studentIds: [randomUUID()] }), 404);
  });
});

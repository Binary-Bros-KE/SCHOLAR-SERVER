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
      message = { raw: "" };
    socket.write("220 fake ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (let i; (i = buffer.indexOf("\r\n")) >= 0; ) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (data) {
          if (line === ".") {
            data = false;
            // Undo quoted-printable soft line breaks so the text can be searched.
            messages.push({ ...message, text: message.raw.replace(/=\n/g, "") });
            message = { raw: "" };
            socket.write("250 OK\r\n");
          } else message.raw += line + "\n";
          continue;
        }
        const command = line.slice(0, 4).toUpperCase();
        if (command === "EHLO" || command === "HELO") socket.write("250 fake\r\n");
        else if (command === "RCPT") {
          message.to = line;
          socket.write("250 OK\r\n");
        } else if (command === "DATA") {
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


test("account extras: photos, student documents, notifications and emailed recovery codes", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const service = createService(pool),
    password = "Scholar classroom fixture password!";
  const a = await service.provision({ schoolName: "Extra A", email: "a@extra.test", name: "Owner A", password });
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
  const owner = await login("a@extra.test");
  const as = (workspace, legacy = "false") => ({ workspace, legacy });
  function api(path, body, auth = owner, ctx = as("admin", "true"), extra = {}) {
    const q = new URLSearchParams({ schoolId: a.schoolId, ...ctx, ...extra });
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
  await ok(api("/institution/commands", { operationId: randomUUID(), version: profile.version, profile: { ...profile.profile, abbreviation: "EXT" } }));
  const theory = randomUUID(),
    practical = randomUUID(),
    courseId = randomUUID();
  await ok(
    api("/courses/commands", {
      operationId: randomUUID(),
      action: "course.create",
      subjectId: courseId,
      version: 0,
      input: {
        name: "Professional Barista Course",
        description: "",
        duration: "5 weeks",
        feeMinor: 3500000,
        color: "brown",
        exams: [
          { id: theory, name: "Theory", weight: 40 },
          { id: practical, name: "Practical", weight: 60 },
        ],
      },
    }),
  );
  const staff = await ok(api("/staff"));
  const department = await ok(api("/staff/commands", { operationId: randomUUID(), action: "department.create", input: { name: "Training" } }));
  const hassan = await ok(
    api("/staff/commands", {
      operationId: randomUUID(),
      action: "employee.create",
      input: {
        firstName: "Hassan",
        lastName: "Tutor",
        email: "hassan@extra.test",
        departmentId: department.id,
        position: "Trainer",
        startDate: "2026-01-05",
        employmentType: "official",
        canAccess: true,
        roleId: staff.roles.find((r) => r.key === "tutor").id,
        password: "12345",
      },
    }),
  );
  const cohort = await ok(
    api("/cohorts/commands", {
      operationId: randomUUID(),
      action: "cohort.create",
      input: {
        name: "Morning Barista",
        courseId,
        tutorId: hassan.id,
        schedule: { label: "Morning", days: ["mon"], startTime: "08:00", endTime: "12:00" },
        startDate: null,
        endDate: null,
        capacity: null,
      },
    }),
  );
  const cash = (await ok(api("/payment-methods"))).rows.find((m) => m.name === "Cash").id;
  const today = admissionDay();
  const admitted = await ok(
    api("/student-admissions/commands", {
      operationId: randomUUID(),
      admission: {
        courseId,
        cohortId: cohort.id,
        admissionDate: today,
        cohortStartDate: "",
        upfrontFeeMinor: 1000000,
        paymentMethod: cash,
        transactionCode: "",
        firstName: "Amina",
        lastName: "Njoroge",
        gender: "female",
        birthDate: "2001-04-12",
        religion: "",
        nationality: "Kenyan",
        email: "amina@extra.test",
        phone: "0712345601",
        nationalId: "ID100001",
        emergencyContact: { firstName: "Mary", lastName: "W", relation: "Mother", phone: "0722000111" },
      },
    }),
  );
  const studentId = admitted.studentId;
  const student = await login("amina@extra.test", "0712345601"),
    tutor = await login("hassan@extra.test", "12345");
  const S = as("student"),
    T = as("tutor");
  const inbox = async (auth, ctx) => ok(api("/notifications", null, auth, ctx));

  await t.test("everyone can set and remove a profile photo", async () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    const photo = (auth, ctx, value) => api("/profile/commands", { action: "photo.update", input: { photo: value } }, auth, ctx);
    assert.equal((await ok(api("/profile", null, student, S))).photo, null);
    await ok(photo(student, S, png));
    assert.equal((await ok(api("/profile", null, student, S))).photo, png);
    await refused(photo(student, S, "data:image/svg+xml;base64,PHN2Zz4="), 400, "PROFILE_INVALID_PHOTO");
    await refused(photo(student, S, "data:image/png;base64," + "A".repeat(200001)), 400, "PROFILE_INVALID_PHOTO");
    await ok(photo(tutor, T, png));
    await ok(photo(student, S, null));
    assert.equal((await ok(api("/profile", null, student, S))).photo, null);
  });

  await t.test("documents are checked, downloadable and only for the office", async () => {
    const pdf = Buffer.from("%PDF-1.4\n1 0 obj << >> endobj\ntrailer << >>\n%%EOF\n");
    const upload = (input, auth = owner, ctx = as("admin", "true")) =>
      api("/student-documents/commands", { action: "document.upload", input: { studentId, kind: "national_id", name: "ID copy.pdf", contentType: "application/pdf", data: pdf.toString("base64"), ...input } }, auth, ctx);
    await refused(upload({ contentType: "image/png" }), 400, "DOCUMENT_INVALID_FILE");
    await refused(upload({ kind: "selfie" }), 400, "DOCUMENT_INVALID_KIND");
    await refused(upload({ data: Buffer.alloc(3 * 1024 * 1024 + 10, 37).toString("base64") }), 400, "DOCUMENT_TOO_LARGE");
    await refused(upload({}, student, S), 403);
    const done = await ok(upload({}));
    assert.equal(done.rows.length, 1);
    assert.equal(done.rows[0].sizeBytes, pdf.length);
    const list = await ok(api("/student-documents", null, owner, as("admin", "true"), { studentId }));
    assert.equal(list.rows[0].name, "ID copy.pdf");
    const file = await api("/student-documents/file", null, owner, as("admin", "true"), { id: done.id });
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("content-type"), "application/pdf");
    assert.equal(file.headers.get("x-content-type-options"), "nosniff");
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
    await refused(api("/student-documents/file", null, student, S, { id: done.id }), 403);
    const gone = await ok(api("/student-documents/commands", { action: "document.delete", input: { id: done.id } }));
    assert.equal(gone.rows.length, 0);
    await refused(api("/student-documents/file", null, owner, as("admin", "true"), { id: done.id }), 404, "DOCUMENT_NOT_FOUND");
  });

  await t.test("quizzes, payments and graduation notify the people they concern", async () => {
    const q1 = randomUUID(),
      q2 = randomUUID();
    const tutorCommand = (action, input, extra = {}) => api("/classroom/commands", { operationId: randomUUID(), action, input, ...extra }, tutor, T);
    const quiz = await ok(
      tutorCommand("quiz.create", {
        cohortId: cohort.id,
        title: "Espresso check",
        questions: [
          { id: q1, type: "choice", prompt: "Extraction time?", points: 2, options: ["10 s", "25–30 s"], answer: 1 },
          { id: q2, type: "short", prompt: "Describe tamping.", points: 3 },
        ],
      }),
    );
    let view = await ok(api("/classroom/quiz", null, tutor, T, { id: quiz.id }));
    await ok(tutorCommand("quiz.publish", {}, { id: quiz.id, version: view.quiz.version }));
    let mine = await inbox(student, S);
    assert.equal(mine.unread, 1);
    assert.equal(mine.rows[0].title, "New quiz: Espresso check");
    assert.equal(mine.rows[0].page, "Quizzes");
    await ok(api("/learning/commands", { operationId: randomUUID(), action: "quiz.submit", input: { quizId: quiz.id, answers: { [q1]: 1, [q2]: "Level and firm." } } }, student, S));
    const theirs = await inbox(tutor, T);
    assert.equal(theirs.rows[0].title, "Answers to mark: Espresso check");
    assert.match(theirs.rows[0].body, /Amina Njoroge/);
    view = await ok(api("/classroom/quiz", null, tutor, T, { id: quiz.id }));
    const sub = await ok(api("/classroom/submission", null, tutor, T, { id: view.submissions[0].id }));
    await ok(tutorCommand("submission.mark", { marks: { [q2]: 3 } }, { id: view.submissions[0].id, version: sub.submission.version }));
    view = await ok(api("/classroom/quiz", null, tutor, T, { id: quiz.id }));
    await ok(tutorCommand("quiz.release", { released: true }, { id: quiz.id, version: view.quiz.version }));
    mine = await inbox(student, S);
    assert.equal(mine.rows[0].title, "Results out: Espresso check");

    await ok(api("/fees/commands", { operationId: randomUUID(), action: "payment.record", input: { studentId, amountMinor: 2500000, paymentMethodId: cash, paidOn: today } }));
    mine = await inbox(student, S);
    assert.equal(mine.rows[0].title, "Payment received: KSh 25,000");
    assert.match(mine.rows[0].body, /balance KSh 0/);

    const e = (await ok(api("/courses/detail/" + courseId))).enrollments[0];
    await ok(api("/courses/commands", { operationId: randomUUID(), action: "results.save", subjectId: e.id, version: e.version, input: { scores: { [theory]: 70, [practical]: 80 } } }));
    await ok(api("/graduation/commands", { operationId: randomUUID(), action: "graduate", input: { cohortId: cohort.id, studentIds: [studentId], graduatedOn: today } }));
    mine = await inbox(student, S);
    assert.equal(mine.rows[0].title, "Congratulations, you have graduated!");
    assert.equal(mine.unread, 4);

    await ok(api("/notifications/commands", { action: "read", ids: [mine.rows[0].id] }, student, S));
    assert.equal((await inbox(student, S)).unread, 3);
    await ok(api("/notifications/commands", { action: "read" }, student, S));
    assert.equal((await inbox(student, S)).unread, 0);
    // One person's notifications are theirs alone.
    assert.equal((await inbox(owner, as("admin", "true"))).rows.length, 0);
  });

  await t.test("a recovery code is emailed through the institution's mail settings", async () => {
    const smtp = fakeSmtp();
    await new Promise((r) => smtp.server.listen(0, "127.0.0.1", r));
    cleanup.push(() => new Promise((r) => smtp.server.close(r)));
    const initial = await ok(api("/admission-settings"));
    await ok(
      api("/admission-settings/commands", {
        version: initial.version,
        settings: {
          ...initial.settings,
          mail: { host: "127.0.0.1", port: smtp.server.address().port, security: "none", username: "", fromName: "Extra College", fromEmail: "office@extra.test" },
        },
      }),
    );
    const post = (path, body) => fetch(base + path, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal((await post("/web/auth/request-recovery", { email: "amina@extra.test" })).status, 200);
    assert.equal(await service.applicationMailer.deliverRecovery(), 1);
    const message = smtp.messages.find((m) => /amina@extra\.test/.test(m.to));
    assert.ok(message, "the code was emailed");
    const token = /recovery code is:\n\n([A-Za-z0-9_-]{20,})/.exec(message.text)?.[1];
    assert.ok(token, message.text);
    const sent = (await pool.query("SELECT sent_at FROM account_outbox WHERE recipient=$1", ["amina@extra.test"])).rows[0];
    assert.ok(sent.sent_at);
    assert.equal(await service.applicationMailer.deliverRecovery(), 0, "sent once");
    assert.equal((await post("/web/auth/recover", { recoveryToken: token, password: "new-pass" })).status, 200);
    await login("amina@extra.test", "new-pass");
  });
});

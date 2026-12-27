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

test(
  "application decisions: acknowledge with deposit email, reject with reason, admit into students",
  { timeout: 180000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar decisions fixture password!";
    const a = await service.provision({ schoolName: "Arobisca Decisions", email: "a@decide.test", name: "Owner A", password });
    const b = await service.provision({ schoolName: "Other Decisions", email: "b@decide.test", name: "Owner B", password });
    const smtp = fakeSmtp();
    await new Promise((r) => smtp.server.listen(0, "127.0.0.1", r));
    const smtpPort = smtp.server.address().port;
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
    const { slug } = (await pool.query("SELECT slug FROM schools WHERE id=$1", [a.schoolId])).rows[0];
    async function login(email) {
      const r = await fetch(base + "/web/auth/login", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(r.status, 200);
      const cookie = r.headers.get("set-cookie").split(";")[0];
      const session = await (await fetch(base + "/web/session", { headers: { Cookie: cookie } })).json();
      return { cookie, csrf: session.csrfToken };
    }
    const owner = await login("a@decide.test"),
      other = await login("b@decide.test");
    function api(path, body, auth = owner, school = a.schoolId, extra = {}) {
      const q = new URLSearchParams({ schoolId: school, legacy: "true", workspace: "admin", ...extra });
      return fetch(base + "/web" + path + "?" + q, {
        method: body ? "POST" : "GET",
        headers: { Origin: origin, Cookie: auth.cookie, "Content-Type": "application/json", "X-Scholar-CSRF": auth.csrf },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    }
    async function ok(r) {
      assert.equal(r.status, 200, await r.clone().text());
      return r.json();
    }
    async function refused(r, status, error) {
      assert.equal(r.status, status, await r.clone().text());
      if (error) assert.equal((await r.json()).error, error);
    }
    // Admission numbers need the abbreviation; the course fee drives the deposit.
    const profile = await ok(await api("/institution"));
    await ok(
      await api("/institution/commands", {
        operationId: randomUUID(),
        version: profile.version,
        profile: { ...profile.profile, abbreviation: "ARB" },
      }),
    );
    const courseId = randomUUID();
    await ok(
      await api("/courses/commands", {
        operationId: randomUUID(),
        action: "course.create",
        subjectId: courseId,
        version: 0,
        input: {
          name: "Professional Barista Course",
          description: "",
          duration: "5 weeks",
          feeMinor: 3500000,
          color: "blue",
          exams: [{ id: randomUUID(), name: "Theory", weight: 100 }],
        },
      }),
    );
    const year = new Date().getUTCFullYear() + 1;
    let applicants = 0;
    async function apply(firstName) {
      const r = await fetch(base + "/web/public/applications?" + new URLSearchParams({ slug }), {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          operationId: randomUUID(),
          courseId,
          firstName,
          lastName: "Wanjiru",
          email: `${firstName.toLowerCase()}${++applicants}@example.test`,
          phone: "0712345678",
          birthDate: "2001-04-12",
          gender: "Female",
          nationality: "Kenyan",
          nationalId: "A1234567",
          religion: "Christian",
          address: "Nairobi",
          qualification: "Secondary education / KCSE",
          grade: "B+",
          previousInstitution: "",
          completionYear: "2019",
          qualificationOther: "",
          intakeMonth: "",
          intakeYear: "",
          preferredStartDate: year + "-01-15",
          classTime: "Evening",
          trainingMode: "Physical classes",
          referralSources: ["Instagram"],
          referralOther: "",
          feePayer: "Self",
          feePayerName: firstName + " Wanjiru",
          feePayerPhone: "0712345678",
          feePayerEmail: "",
          feePayerOther: "",
          nextOfKinName: "Mary Wanjiru",
          nextOfKinRelationship: "Mother",
          nextOfKinPhone: "0722000111",
          nextOfKinEmail: "",
          emergencySameAsNextOfKin: true,
          emergencyFirstName: "",
          emergencyLastName: "",
          emergencyRelationship: "",
          emergencyPhone: "",
          message: "",
          consent: true,
          rulesAccepted: true,
          mediaConsent: false,
          website: "",
        }),
      });
      assert.equal(r.status, 201, await r.clone().text());
      return (await r.json()).reference;
    }
    const detail = async (id) => ok(await api("/applications/detail", null, owner, a.schoolId, { id }));
    const command = async (id, action, extra = {}, auth = owner, school = a.schoolId) => {
      const { application } = await detail(id);
      return api("/applications/commands", { operationId: randomUUID(), applicationId: id, version: application.version, action, ...extra }, auth, school);
    };
    const mail = (patch = {}) => ({ host: "127.0.0.1", port: smtpPort, security: "none", username: "", fromName: "Arobisca Admissions", fromEmail: "admissions@arobisca.test", ...patch });
    let settingsVersion = 0;
    async function saveSettings(settings) {
      const r = await ok(await api("/admission-settings/commands", { version: settingsVersion, settings }));
      settingsVersion = r.version;
      return r;
    }
    const today = admissionDay();
    // Built-in payment methods are added the first time they are read.
    const mpesa = (await ok(await api("/payment-methods"))).rows.find((m) => m.name === "M-PESA").id;
    const admission = (patch = {}) => ({
      admissionDate: today,
      cohortStartDate: "",
      upfrontFeeMinor: 1750000,
      paymentMethod: mpesa,
      transactionCode: "QGH7ABC123",
      ...patch,
    });

    await t.test("settings keep the deposit rule and seal the mail password", async () => {
      const initial = await ok(await api("/admission-settings"));
      assert.equal(initial.version, 0);
      assert.deepEqual(initial.settings.deposit, { type: "percent", value: 0 });
      await refused(await api("/admission-settings", null, other), 403);
      await refused(
        await api("/admission-settings/commands", { version: 0, settings: { ...initial.settings, deposit: { type: "percent", value: 10001 } } }),
        400,
        "ADMISSION_SETTINGS_INVALID_DEPOSIT",
      );
      await refused(
        await api("/admission-settings/commands", { version: 0, settings: { ...initial.settings, mail: mail({ fromEmail: "" }) } }),
        400,
        "ADMISSION_SETTINGS_INVALID_MAIL_FROM",
      );
      const base = { deposit: { type: "percent", value: 5000 }, paymentInstructions: "Pay via M-PESA Paybill 123456." };
      const withLogin = await saveSettings({ ...base, mail: mail({ username: "admissions", password: "app-password-secret" }) });
      assert.equal(withLogin.passwordSet, true);
      assert.doesNotMatch(JSON.stringify(withLogin), /app-password-secret/);
      const row = (await pool.query("SELECT payload,mail_password_sealed FROM institution_admission_settings WHERE school_id=$1", [a.schoolId])).rows[0];
      assert.ok(row.mail_password_sealed);
      assert.doesNotMatch(row.mail_password_sealed + JSON.stringify(row.payload), /app-password-secret/);
      // Leaving the password out keeps it; removing the username drops it.
      assert.equal((await saveSettings({ ...base, mail: mail({ username: "admissions" }) })).passwordSet, true);
      assert.equal((await saveSettings({ ...base, mail: mail() })).passwordSet, false);
      await refused(await api("/admission-settings/commands", { version: 0, settings: { ...base, mail: mail() } }), 409, "STALE_ADMISSION_SETTINGS");
      const sent = await ok(await api("/admission-settings/test-email", { to: "owner@example.test" }));
      assert.deepEqual(sent, { sent: true });
      assert.match(smtp.messages.at(-1).text, /settings are working/);
    });

    let admittedId;
    await t.test("acknowledging emails the deposit request; admitting moves the applicant to students", async () => {
      const id = await apply("Amina");
      const list = await ok(await api("/applications"));
      assert.equal(list.rows[0].status, "new");
      assert.equal(list.stats.new, 1);
      await refused(await command(id, "admit", { admission: admission() }), 409, "APPLICATION_INVALID_TRANSITION");
      const first = await detail(id);
      assert.equal(first.deposit.requiredMinor, 1750000);
      const before = smtp.messages.length;
      const operationId = randomUUID();
      const body = { operationId, applicationId: id, version: 1, action: "acknowledge" };
      const acknowledged = await ok(await api("/applications/commands", body));
      assert.equal(acknowledged.status, "acknowledged");
      assert.equal(acknowledged.version, 2);
      assert.equal((await ok(await api("/applications/commands", body))).replayed, true);
      await refused(await api("/applications/commands", { ...body, operationId: randomUUID() }), 409, "STALE_APPLICATION");
      await service.applicationMailer.flush();
      assert.equal(smtp.messages.length, before + 1);
      const email = smtp.messages.at(-1);
      assert.match(email.to, /amina1@example\.test/);
      for (const text of ["KSh 17,500", "50% of the course fee of KSh 35,000", "Paybill 123456", id])
        assert.ok(email.text.includes(text), `Email mentions ${text}`);
      assert.equal((await detail(id)).emails[0].status, "sent");
      // Other institutions can neither see nor decide this application.
      await refused(await api("/applications/detail", null, other, b.schoolId, { id }), 404, "APPLICATION_NOT_FOUND");
      await refused(await api("/applications/commands", { operationId: randomUUID(), applicationId: id, version: 2, action: "reject", reason: "Not suitable" }, other), 403);
      await refused(await command(id, "admit", { admission: admission({ upfrontFeeMinor: 1000000 }) }), 409, "APPLICATION_DEPOSIT_TOO_LOW");
      await refused(await command(id, "admit", { admission: admission({ gender: "male" }) }), 400, "INVALID_INPUT");
      const admitted = await ok(await command(id, "admit", { admission: admission() }));
      const month = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"][Number(today.slice(5, 7)) - 1];
      assert.equal(admitted.admissionNumber, `ARB-${month}-0001`);
      const student = (await pool.query("SELECT payload FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2", [a.schoolId, admitted.studentId])).rows[0];
      assert.equal(student.payload.admissionNumber, admitted.admissionNumber);
      assert.equal(student.payload.firstName, "Amina");
      const kept = (await pool.query("SELECT payload FROM student_admissions WHERE school_id=$1 AND student_id=$2", [a.schoolId, admitted.studentId])).rows[0].payload;
      assert.equal(kept.upfrontFeeMinor, 1750000);
      assert.equal(kept.religion, "christian");
      assert.equal(kept.email, "amina1@example.test");
      // Personal details and the emergency contact come from the application, not the admit form.
      assert.equal(kept.gender, "female");
      assert.equal(kept.phone, "0712345678");
      assert.equal(kept.nationalId, "A1234567");
      assert.deepEqual(kept.emergencyContact, { firstName: "Mary", lastName: "Wanjiru", relation: "Mother", phone: "0722000111" });
      const after = await detail(id);
      assert.equal(after.application.status, "admitted");
      assert.equal(after.application.student_id, admitted.studentId);
      assert.equal((await ok(await api("/applications"))).rows.length, 0, "Admitted applications leave the open list");
      assert.ok(
        !(await ok(await api("/applications", null, owner, a.schoolId, { status: "all" }))).rows.some((r) => r.id === id),
        "and the full list: they move to Students",
      );
      assert.equal((await ok(await api("/applications", null, owner, a.schoolId, { status: "admitted" }))).rows[0].id, id);
      // The admitted student shows in the administrators' directory, linked to the application.
      const directory = await ok(await api("/student-directory"));
      assert.equal(directory.rows[0].id, admitted.studentId);
      assert.equal(directory.rows[0].admission.course.name, "Professional Barista Course");
      assert.equal(directory.stats.active, 1);
      assert.equal((await ok(await api("/student-directory", null, owner, a.schoolId, { search: "ARB-" }))).rows.length, 1);
      assert.equal((await ok(await api("/student-directory", null, owner, a.schoolId, { status: "archived" }))).rows.length, 0);
      const profile = await ok(await api("/student-directory/detail", null, owner, a.schoolId, { id: admitted.studentId }));
      assert.equal(profile.application.id, id);
      assert.equal(profile.courses[0].status, "active");
      await refused(await api("/student-directory/detail", null, other, b.schoolId, { id: admitted.studentId }), 404, "STUDENT_NOT_FOUND");
      await refused(await api("/student-directory", null, other), 403);
      admittedId = id;
    });

    await t.test("rejecting needs a reason and emails it to the applicant", async () => {
      const id = await apply("Brian");
      await refused(await command(id, "reject"), 400, "APPLICATION_REASON_REQUIRED");
      await refused(await command(id, "reject", { reason: "  " }), 400, "APPLICATION_REASON_REQUIRED");
      const rejected = await ok(await command(id, "reject", { reason: "The intake is full." }));
      assert.equal(rejected.status, "rejected");
      await service.applicationMailer.flush();
      assert.match(smtp.messages.at(-1).text, /Reason: The intake is full\./);
      await refused(await command(id, "acknowledge"), 409, "APPLICATION_INVALID_TRANSITION");
      await refused(await command(admittedId, "reject", { reason: "Too late" }), 409, "APPLICATION_INVALID_TRANSITION");
      const stats = (await ok(await api("/applications", null, owner, a.schoolId, { status: "all" }))).stats;
      assert.deepEqual([stats.new, stats.acknowledged, stats.admitted, stats.rejected], [0, 0, 1, 1]);
    });

    await t.test("emails wait for a mail server, retry, and can be sent again after failing", async () => {
      const base = { deposit: { type: "fixed", value: 500000 }, paymentInstructions: "" };
      await saveSettings({ ...base, mail: mail({ host: "", fromEmail: "" }) });
      const id = await apply("Cynthia");
      assert.equal((await detail(id)).deposit.requiredMinor, 500000);
      await ok(await command(id, "acknowledge"));
      const before = smtp.messages.length;
      await service.applicationMailer.flush();
      let email = (await detail(id)).emails[0];
      assert.equal(email.status, "queued");
      assert.equal(email.last_error, "MAIL_NOT_CONFIGURED");
      await saveSettings({ ...base, mail: mail() });
      await service.applicationMailer.flush();
      assert.equal(smtp.messages.length, before + 1);
      assert.match(smtp.messages.at(-1).text, /KSh 5,000\./);
      // A refused connection backs off, and gives up after six attempts.
      const closed = createServer();
      await new Promise((r) => closed.listen(0, "127.0.0.1", r));
      const closedPort = closed.address().port;
      await new Promise((r) => closed.close(r));
      await saveSettings({ ...base, mail: mail({ port: closedPort }) });
      const failing = await apply("Dennis");
      await ok(await command(failing, "acknowledge"));
      await service.applicationMailer.flush();
      email = (await detail(failing)).emails[0];
      assert.equal(email.status, "queued");
      assert.ok(email.last_error);
      await pool.query("UPDATE application_emails SET attempts=5,next_attempt_at=now() WHERE school_id=$1 AND application_id=$2", [a.schoolId, failing]);
      await service.applicationMailer.flush();
      assert.equal((await detail(failing)).emails[0].status, "failed");
      await saveSettings({ ...base, mail: mail() });
      await ok(await command(failing, "retry-email"));
      await service.applicationMailer.flush();
      assert.equal((await detail(failing)).emails[0].status, "sent");
      await refused(await command(failing, "retry-email"), 409, "APPLICATION_NO_FAILED_EMAIL");
    });
  },
);

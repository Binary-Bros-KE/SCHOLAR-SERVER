import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { admissionDay } from "../src/domain/admissions.js";

test(
  "student admission: one form creates the student, enrolls the course and keeps admission details",
  { timeout: 120000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar admissions fixture password!";
    const a = await service.provision({ schoolName: "Admit A", email: "a@admit.test", name: "Owner A", password });
    const b = await service.provision({ schoolName: "Admit B", email: "b@admit.test", name: "Owner B", password });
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
    const owner = await login("a@admit.test"),
      other = await login("b@admit.test");
    function api(path, body, auth = owner, school = a.schoolId) {
      const q = new URLSearchParams({ schoolId: school, legacy: "true", workspace: "admin" });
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
    const today = admissionDay();
    const mpesa = (await ok(await api("/payment-methods"))).rows.find((m) => m.name === "M-PESA").id;
    const form = (overrides = {}) => ({
      courseId,
      admissionDate: today,
      cohortStartDate: "",
      upfrontFeeMinor: 1000000,
      paymentMethod: mpesa,
      transactionCode: "qgh7abc123",
      firstName: "Amina",
      lastName: "Wanjiru",
      gender: "female",
      birthDate: "2001-04-12",
      religion: "christian",
      nationality: "Kenyan",
      email: "Amina@Example.com",
      phone: "+254 712 345 678",
      nationalId: "12345678",
      emergencyContact: { firstName: "Joseph", lastName: "Wanjiru", relation: "Father", phone: "0722000111" },
      ...overrides,
    });
    const admit = (admission, auth, school) => api("/student-admissions/commands", { operationId: randomUUID(), admission }, auth, school);
    const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
    const month = MONTHS[Number(today.slice(5, 7)) - 1];
    const profile = (overrides = {}) => ({
      name: "Admit A Training Institute",
      shortName: "Admit A",
      abbreviation: "arb",
      location: { address: "Kenyatta Avenue", city: "Nairobi", country: "Kenya" },
      owner: { name: "Owner A", phone: "+254 700 000 001", email: "Owner@Admit.test" },
      logo: "data:image/png;base64,iVBORw0KGgo=",
      favicon: "",
      ...overrides,
    });
    const saveProfile = (version, p, auth, school) =>
      api("/institution/commands", { operationId: randomUUID(), version, profile: p }, auth, school);

    await t.test("the institution profile starts from the tenant record and stores the abbreviation", async () => {
      const initial = await ok(await api("/institution"));
      assert.equal(initial.version, 0);
      assert.equal(initial.profile.name, "Admit A");
      assert.equal(initial.profile.abbreviation, "");
      await refused(await admit(form()), 409, "STUDENT_ADMISSION_ABBREVIATION_REQUIRED");
      for (const [bad, code] of [
        [{ abbreviation: "A" }, "INSTITUTION_INVALID_ABBREVIATION"],
        [{ abbreviation: "1AB" }, "INSTITUTION_INVALID_ABBREVIATION"],
        [{ abbreviation: "TOOLONG" }, "INSTITUTION_INVALID_ABBREVIATION"],
        [{ logo: "data:image/svg+xml;base64,PHN2Zz4=" }, "INSTITUTION_INVALID_LOGO"],
        [{ owner: { name: "", phone: "12", email: "" } }, "INSTITUTION_INVALID_OWNER_PHONE"],
      ])
        await refused(await saveProfile(0, profile(bad)), 400, code);
      const saved = await ok(await saveProfile(0, profile()));
      assert.equal(saved.version, 1);
      assert.equal(saved.profile.abbreviation, "ARB");
      assert.equal(saved.profile.owner.email, "owner@admit.test");
      assert.equal(saved.profile.owner.phone, "+254700000001");
      await refused(await saveProfile(0, profile()), 409, "STALE_INSTITUTION_PROFILE");
      assert.equal((await ok(await api("/institution"))).profile.logo, "data:image/png;base64,iVBORw0KGgo=");
      const f = await ok(await api("/student-admissions/form"));
      assert.equal(f.abbreviation, "ARB");
      assert.equal(f.nextNumber, 1);
    });

    await t.test("the form offers the current year and active courses", async () => {
      const f = await ok(await api("/student-admissions/form"));
      assert.equal(f.academicYear, Number(today.slice(0, 4)));
      assert.deepEqual(f.courses.map((c) => [c.name, c.duration, c.feeMinor]), [["Professional Barista Course", "5 weeks", 3500000]]);
    });

    let admitted;
    await t.test("registering creates the student, its sync change, enrollment and admission record", async () => {
      const command = { operationId: randomUUID(), admission: form() };
      admitted = await ok(await api("/student-admissions/commands", command));
      assert.equal(admitted.admissionNumber, `ARB-${month}-0001`);
      assert.equal(admitted.name, "Amina Wanjiru");
      assert.equal((await ok(await api("/student-admissions/commands", command))).replayed, true);
      const student = (await pool.query("SELECT payload FROM sync_records WHERE school_id=$1 AND entity_type='student' AND entity_id=$2", [a.schoolId, admitted.studentId])).rows[0].payload;
      assert.deepEqual(student, { admissionNumber: `ARB-${month}-0001`, firstName: "Amina", lastName: "Wanjiru", birthDate: "2001-04-12", active: true });
      assert.equal((await pool.query("SELECT 1 FROM sync_changes WHERE school_id=$1 AND record->>'entityId'=$2", [a.schoolId, admitted.studentId])).rowCount, 1);
      const record = (await pool.query("SELECT academic_year,payload FROM student_admissions WHERE school_id=$1 AND student_id=$2", [a.schoolId, admitted.studentId])).rows[0];
      assert.equal(record.academic_year, Number(today.slice(0, 4)));
      assert.equal(record.payload.email, "amina@example.com");
      assert.equal(record.payload.phone, "+254712345678");
      assert.equal(record.payload.transactionCode, "QGH7ABC123");
      // The method's name is kept with the admission, alongside its ID.
      assert.equal(record.payload.paymentMethod, "M-PESA");
      assert.equal(record.payload.paymentMethodId, mpesa);
      // The fee paid at admission is a Finance payment with a receipt, credited to the student's
      // Finance account, listed in Finance → Transactions and on the student's profile.
      assert.match(admitted.receiptNumber, /^RCP-[0-9]{4}-000001$/);
      assert.equal(record.payload.receiptNumber, admitted.receiptNumber);
      const paid = (
        await pool.query(
          "SELECT id,number,amount_minor::text AS amount,method,reference,status FROM finance_payments WHERE school_id=$1 AND student_id=$2",
          [a.schoolId, admitted.studentId],
        )
      ).rows;
      assert.deepEqual(paid.map(({ id, ...p }) => p), [
        { number: admitted.receiptNumber, amount: "1000000", method: "mobile_money", reference: "QGH7ABC123", status: "posted" },
      ]);
      assert.equal(record.payload.financePaymentId, paid[0].id);
      const ledger = (
        await pool.query(
          "SELECT e.account,e.movement_minor::text AS m FROM finance_entries e JOIN finance_journals j ON j.school_id=e.school_id AND j.id=e.journal_id WHERE j.school_id=$1 AND j.source_id=$2 ORDER BY e.account",
          [a.schoolId, paid[0].id],
        )
      ).rows;
      assert.deepEqual(ledger, [
        { account: "mobile_money", m: "1000000" },
        { account: "student_control", m: "-1000000" },
      ]);
      const txn = (
        await pool.query(
          "SELECT direction,category,amount_minor::text AS amount,payment_method,reference,party,student_id,status,source FROM transactions WHERE school_id=$1",
          [a.schoolId],
        )
      ).rows;
      assert.deepEqual(txn, [
        { direction: "in", category: "fee", amount: "1000000", payment_method: "M-PESA", reference: "QGH7ABC123", party: "Amina Wanjiru", student_id: admitted.studentId, status: "completed", source: "finance-payment" },
      ], "recorded once, through Finance");
      const profile = await ok(
        await fetch(base + "/web/student-directory/detail?" + new URLSearchParams({ schoolId: a.schoolId, legacy: "true", workspace: "admin", id: admitted.studentId }), {
          headers: { Origin: origin, Cookie: owner.cookie },
        }),
      );
      assert.deepEqual(
        profile.payments.map((p) => [p.receiptNumber, p.amountMinor, p.paymentMethod, p.reference, p.status]),
        [[admitted.receiptNumber, "1000000", "M-PESA", "QGH7ABC123", "completed"]],
      );
      assert.deepEqual(record.payload.course, { id: courseId, name: "Professional Barista Course", duration: "5 weeks", feeMinor: 3500000 });
      assert.equal(record.payload.emergencyContact.relation, "Father");
      const detail = await ok(await api("/courses/detail/" + courseId));
      assert.equal(detail.course.enrolled, 1);
      assert.equal(detail.enrollments[0].student.id, admitted.studentId);
      const audit = (await pool.query("SELECT details FROM audit_events WHERE school_id=$1 AND event='student.admitted'", [a.schoolId])).rows;
      assert.equal(audit.length, 1);
    });

    await t.test("an admitted student can sign in at once: email login, phone number password", async () => {
      assert.equal(admitted.login, "created");
      const signIn = (password) =>
        fetch(base + "/web/auth/login", {
          method: "POST",
          headers: { Origin: origin, "Content-Type": "application/json" },
          body: JSON.stringify({ email: "amina@example.com", password }),
        });
      assert.equal((await signIn("wrong-password")).status, 401);
      const r = await signIn("+254712345678");
      assert.equal(r.status, 200, await r.clone().text());
      const cookie = r.headers.get("set-cookie").split(";")[0];
      const session = await (await fetch(base + "/web/session", { headers: { Cookie: cookie } })).json();
      assert.deepEqual(
        session.choices.map((c) => [c.schoolId, c.workspace]),
        [[a.schoolId, "student"]],
      );
      const grant = (
        await pool.query(
          "SELECT scope_ids FROM workspace_assignments w JOIN users u ON u.id=w.user_id WHERE u.email=$1 AND w.school_id=$2",
          ["amina@example.com", a.schoolId],
        )
      ).rows;
      assert.deepEqual(grant, [{ scope_ids: [admitted.studentId] }]);

      // An administrator resets the password (no inbox access, a quiz waiting): the new one works,
      // the old one doesn't, and the student's open session is signed out.
      const detail = await ok(
        await fetch(base + "/web/student-directory/detail?" + new URLSearchParams({ schoolId: a.schoolId, legacy: "true", workspace: "admin", id: admitted.studentId }), {
          headers: { Origin: origin, Cookie: owner.cookie },
        }),
      );
      assert.deepEqual(detail.login, { email: "amina@example.com", canReset: true });
      const reset = (body, auth = owner, school = a.schoolId) => api("/student-directory/password", body, auth, school);
      await refused(await reset({ studentId: admitted.studentId, password: "1234" }), 400, "PASSWORD_TOO_SHORT");
      await refused(await reset({ studentId: admitted.studentId, password: "New quiz password" }, other, b.schoolId), 404, "STUDENT_NOT_FOUND");
      assert.deepEqual(await ok(await reset({ studentId: admitted.studentId, password: "New quiz password" })), { reset: true, email: "amina@example.com" });
      assert.equal((await fetch(base + "/web/session", { headers: { Cookie: cookie } })).status, 401, "old session signed out");
      assert.equal((await signIn("+254712345678")).status, 401);
      assert.equal((await signIn("New quiz password")).status, 200);
      const audit = (await pool.query("SELECT details FROM audit_events WHERE school_id=$1 AND event='student.password_reset'", [a.schoolId])).rows;
      assert.deepEqual(audit, [{ details: { email: "amina@example.com" } }]);

      // A photo the student sets in their own Settings shows in the administrators' student list.
      const again = await signIn("New quiz password");
      const studentCookie = again.headers.get("set-cookie").split(";")[0];
      const studentCsrf = (await (await fetch(base + "/web/session", { headers: { Cookie: studentCookie } })).json()).csrfToken;
      const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString("base64");
      const set = await fetch(base + "/web/profile/commands?" + new URLSearchParams({ schoolId: a.schoolId, legacy: "false", workspace: "student" }), {
        method: "POST",
        headers: { Origin: origin, Cookie: studentCookie, "Content-Type": "application/json", "X-Scholar-CSRF": studentCsrf },
        body: JSON.stringify({ action: "photo.update", input: { photo: "data:image/jpeg;base64," + jpeg } }),
      });
      assert.equal(set.status, 200, await set.clone().text());
      const adminQuery = { schoolId: a.schoolId, legacy: "true", workspace: "admin" };
      const list = await ok(await fetch(base + "/web/student-directory?" + new URLSearchParams(adminQuery), { headers: { Origin: origin, Cookie: owner.cookie } }));
      assert.equal(list.rows.find((r) => r.id === admitted.studentId).photo, true);
      const withPhoto = await ok(
        await fetch(base + "/web/student-directory/detail?" + new URLSearchParams({ ...adminQuery, id: admitted.studentId }), { headers: { Origin: origin, Cookie: owner.cookie } }),
      );
      assert.equal(withPhoto.photo, "data:image/jpeg;base64," + jpeg);
      const image = await fetch(base + "/web/student-directory/photo?" + new URLSearchParams({ ...adminQuery, id: admitted.studentId }), { headers: { Cookie: owner.cookie } });
      assert.equal(image.status, 200);
      assert.equal(image.headers.get("content-type"), "image/jpeg");
      assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(jpeg, "base64"));
      const foreign = await fetch(base + "/web/student-directory/photo?" + new URLSearchParams({ schoolId: b.schoolId, legacy: "true", workspace: "admin", id: admitted.studentId }), {
        headers: { Cookie: other.cookie },
      });
      assert.equal(foreign.status, 404, "another school cannot read the photo");
    });

    await t.test("invalid or conflicting admissions are refused without side effects", async () => {
      await refused(await admit(form({ upfrontFeeMinor: 3500001 })), 400, "STUDENT_ADMISSION_FEE_EXCEEDS_COURSE");
      await refused(await admit(form({ birthDate: today })), 400, "STUDENT_ADMISSION_INVALID_BIRTH_DATE");
      await refused(await admit(form({ email: "nope" })), 400, "STUDENT_ADMISSION_INVALID_EMAIL");
      await refused(await admit(form({ phone: "12" })), 400, "STUDENT_ADMISSION_INVALID_PHONE");
      await refused(await admit(form({ gender: "x" })), 400, "STUDENT_ADMISSION_INVALID_GENDER");
      await refused(await admit(form({ admissionDate: "2999-01-01" })), 400, "STUDENT_ADMISSION_INVALID_ADMISSION_DATE");
      await refused(await admit(form({ emergencyContact: { firstName: "J", lastName: "W", relation: "", phone: "0722000111" } })), 400, "STUDENT_ADMISSION_INVALID_EMERGENCY_CONTACT");
      await refused(await admit(form({ courseId: randomUUID() })), 409, "STUDENT_ADMISSION_COURSE_UNAVAILABLE");
      // Payment methods come from the institution's table; M-PESA needs a reference when a fee is paid.
      await refused(await admit(form({ paymentMethod: "mpesa" })), 400, "STUDENT_ADMISSION_INVALID_PAYMENT_METHOD");
      await refused(await admit(form({ paymentMethod: randomUUID() })), 400, "PAYMENT_METHOD_UNAVAILABLE");
      await refused(await admit(form({ transactionCode: "" })), 400, "PAYMENT_REFERENCE_REQUIRED");
      // One M-PESA code cannot pay two admissions.
      await refused(await admit(form({ firstName: "Dup", nationalId: "33333333" })), 409, "FINANCE_DUPLICATE_PAYMENT");
      const methods = (await ok(await api("/payment-methods"))).rows;
      const cheque = methods.find((m) => m.name === "Cheque");
      await ok(
        await api("/payment-methods/commands", {
          operationId: randomUUID(),
          action: "update",
          id: cheque.id,
          version: cheque.version,
          input: { name: cheque.name, referenceRequired: true, codeLabel: "", code: "", secondaryLabel: "", secondaryCode: "", financeAccount: "bank", active: false },
        }),
      );
      await refused(await admit(form({ paymentMethod: cheque.id })), 400, "PAYMENT_METHOD_UNAVAILABLE");
      assert.ok(!(await ok(await api("/student-admissions/form"))).paymentMethods.some((m) => m.id === cheque.id), "inactive methods are not offered");
      const students = (await pool.query("SELECT count(*)::int AS n FROM sync_records WHERE school_id=$1 AND entity_type='student'", [a.schoolId])).rows[0].n;
      assert.equal(students, 1);
    });

    await t.test("numbers keep counting, use the admission month and skip numbers already taken", async () => {
      const second = await ok(await admit(form({ firstName: "Brian", nationalId: "22222222", transactionCode: "QGH7BRIAN2" })));
      assert.equal(second.admissionNumber, `ARB-${month}-0002`);
      // Same email as the first student: that login keeps its own password, and no second login is made.
      assert.equal(second.login, "email-in-use");
      assert.equal((await pool.query("SELECT count(*)::int AS n FROM users WHERE email=$1", ["amina@example.com"])).rows[0].n, 1);
      // A student already holding the next number (e.g. imported) is skipped, not duplicated.
      await pool.query(
        "INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) VALUES($1,'student',$2,1,$3)",
        [a.schoolId, randomUUID(), { admissionNumber: `ARB-JAN-0003`, firstName: "Imported", lastName: "Student", active: true }],
      );
      const january = await ok(await admit(form({ firstName: "Cynthia", admissionDate: today.slice(0, 4) + "-01-15", transactionCode: "QGH7CYN003" })));
      assert.equal(january.admissionNumber, "ARB-JAN-0004");
      const next = await ok(await api("/student-admissions/form"));
      assert.equal(next.nextNumber, 5);
      // Cash has no reference of its own, so the admission number stands in for it in Finance.
      const cash = (await ok(await api("/payment-methods"))).rows.find((m) => m.name === "Cash").id;
      const esther = await ok(await admit(form({ firstName: "Esther", nationalId: "44444444", paymentMethod: cash, transactionCode: "" })));
      const cashPaid = (
        await pool.query("SELECT method,reference FROM finance_payments WHERE school_id=$1 AND student_id=$2", [a.schoolId, esther.studentId])
      ).rows;
      assert.deepEqual(cashPaid, [{ method: "cash", reference: esther.admissionNumber }]);
    });

    await t.test("another institution cannot admit into this course or read this form", async () => {
      await refused(await api("/student-admissions/form", null, other), 403);
      await refused(await api("/institution", null, other), 403);
      await refused(await admit(form(), other, b.schoolId), 409, "STUDENT_ADMISSION_COURSE_UNAVAILABLE");
      assert.equal((await ok(await api("/institution", null, other, b.schoolId))).profile.abbreviation, "");
      assert.deepEqual((await ok(await api("/student-admissions/form", null, other, b.schoolId))).courses, []);
    });
  },
);

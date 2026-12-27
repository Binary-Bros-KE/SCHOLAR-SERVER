import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { admissionDay } from "../src/domain/admissions.js";

test("graduation: checks results and fees, issues certificates, lists alumni and verifies certificates", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const service = createService(pool),
    password = "Scholar classroom fixture password!";
  const a = await service.provision({ schoolName: "Grad A", email: "a@grad.test", name: "Owner A", password });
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
  const owner = await login("a@grad.test");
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
  await ok(api("/institution/commands", { operationId: randomUUID(), version: profile.version, profile: { ...profile.profile, abbreviation: "GRD" } }));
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
  const cohort = await ok(
    api("/cohorts/commands", {
      operationId: randomUUID(),
      action: "cohort.create",
      input: {
        name: "Morning Barista",
        courseId,
        tutorId: null,
        schedule: { label: "Morning", days: ["mon"], startTime: "08:00", endTime: "12:00" },
        startDate: null,
        endDate: null,
        capacity: null,
      },
    }),
  );
  const cash = (await ok(api("/payment-methods"))).rows.find((m) => m.name === "Cash").id;
  const today = admissionDay();
  let n = 0;
  const admit = async (deposit) => {
    n++;
    const r = await ok(
      api("/student-admissions/commands", {
        operationId: randomUUID(),
        admission: {
          courseId,
          cohortId: cohort.id,
          admissionDate: today,
          cohortStartDate: "",
          upfrontFeeMinor: deposit,
          paymentMethod: cash,
          transactionCode: "",
          firstName: "Student",
          lastName: "Number" + n,
          gender: "female",
          birthDate: "2001-04-12",
          religion: "",
          nationality: "Kenyan",
          email: `student${n}@grad.test`,
          phone: "07123456" + String(n).padStart(2, "0"),
          nationalId: "ID" + (100000 + n),
          emergencyContact: { firstName: "Mary", lastName: "W", relation: "Mother", phone: "0722000111" },
        },
      }),
    );
    return { ...r, email: `student${n}@grad.test`, phone: "07123456" + String(n).padStart(2, "0") };
  };
  const s1 = await admit(3500000),
    s2 = await admit(0),
    s3 = await admit(3500000);
  const enrollments = async () => (await ok(api("/courses/detail/" + courseId))).enrollments;
  const results = async (studentId, scores) => {
    const e = (await enrollments()).find((x) => x.student.id === studentId);
    return api("/courses/commands", { operationId: randomUUID(), action: "results.save", subjectId: e.id, version: e.version, input: { scores } });
  };
  await ok(results(s1.studentId, { [theory]: 70, [practical]: 90 }));
  await ok(results(s2.studentId, { [theory]: 60, [practical]: 60 }));
  await ok(results(s3.studentId, { [theory]: 80 }));
  const student1 = await login(s1.email, s1.phone),
    student3 = await login(s3.email, s3.phone);
  const graduate = (input) =>
    api("/graduation/commands", { operationId: randomUUID(), action: "graduate", input: { cohortId: cohort.id, graduatedOn: today, ...input } });
  let certificate;

  await t.test("the cohort shows who can graduate and why others cannot yet", async () => {
    const list = await ok(api("/graduation"));
    assert.equal(list.cohorts[0].students, 3);
    const view = await ok(api("/graduation/cohort", null, owner, as("admin", "true"), { id: cohort.id }));
    const by = Object.fromEntries(view.students.map((x) => [x.id, x]));
    assert.deepEqual(by[s1.studentId].issues, []);
    assert.equal(by[s1.studentId].grade.finalScore, 82);
    assert.deepEqual(by[s2.studentId].issues, ["FEES_OUTSTANDING"]);
    assert.deepEqual(by[s3.studentId].issues, ["RESULTS_INCOMPLETE"]);
  });

  await t.test("graduating checks results and fees, numbers certificates and locks results", async () => {
    await refused(graduate({ studentIds: [s3.studentId] }), 409, "GRADUATION_RESULTS_INCOMPLETE");
    await refused(graduate({ studentIds: [s1.studentId, s2.studentId] }), 409, "GRADUATION_FEES_OUTSTANDING");
    await refused(graduate({ studentIds: [s2.studentId], waiveFees: true }), 400, "GRADUATION_INVALID_REASON");
    await refused(graduate({ studentIds: [s1.studentId], graduatedOn: "2999-01-01" }), 400, "GRADUATION_INVALID_DATE");
    const operationId = randomUUID(),
      input = { cohortId: cohort.id, graduatedOn: today, studentIds: [s1.studentId] };
    const done = await ok(api("/graduation/commands", { operationId, action: "graduate", input }));
    assert.equal(done.graduated[0].certificateNumber, `GRD-${today.slice(0, 4)}-00001`);
    assert.equal((await ok(api("/graduation/commands", { operationId, action: "graduate", input }))).replayed, true);
    await refused(graduate({ studentIds: [s1.studentId] }), 409, "GRADUATION_ALREADY");
    await refused(results(s1.studentId, { [theory]: 99, [practical]: 90 }), 409, "GRADUATION_RESULTS_LOCKED");
    const waived = await ok(graduate({ studentIds: [s2.studentId], waiveFees: true, reason: "Sponsor pays after graduation" }));
    assert.match(waived.graduated[0].certificateNumber, /-00002$/);
    certificate = done.graduated[0];
  });

  await t.test("graduates are listed in alumni and see their own certificate", async () => {
    const alumni = await ok(api("/alumni"));
    assert.equal(alumni.stats.graduated, 2);
    assert.equal(alumni.rows.length, 2);
    const waived = (await ok(api("/alumni", null, owner, as("admin", "true"), { search: "Number2" }))).rows[0];
    assert.equal(waived.payload.feesWaived.reason, "Sponsor pays after graduation");
    const detail = await ok(api("/certificates/detail", null, owner, as("admin", "true"), { id: certificate.graduationId }));
    assert.equal(detail.graduation.payload.courseName, "Professional Barista Course");
    assert.equal(detail.graduation.finalScore, 82);
    const mine = await ok(api("/my-certificates", null, student1, as("student")));
    assert.equal(mine.certificates.length, 1);
    assert.equal(mine.certificates[0].graduatedBy, undefined);
    assert.equal((await ok(api("/my-certificates", null, student3, as("student")))).certificates.length, 0);
    await refused(api("/alumni", null, student1, as("student")), 403);
    // Graduates move from Students to Alumni; the student still finishing stays.
    const students = await ok(api("/student-directory", null, owner, as("admin", "true"), { status: "all" }));
    assert.deepEqual(students.rows.map((r) => r.id), [s3.studentId]);
    assert.equal(students.stats.active, 1);
  });

  await t.test("anyone can verify a certificate number; a revoked one shows as revoked", async () => {
    const slug = (await pool.query("SELECT slug FROM schools WHERE id=$1", [a.schoolId])).rows[0].slug;
    const verify = async (number) =>
      (await fetch(base + "/web/public/certificates?" + new URLSearchParams({ slug, number }), { headers: { Origin: origin } })).json();
    const found = await verify(certificate.certificateNumber.toLowerCase());
    assert.equal(found.found, true);
    assert.equal(found.certificate.status, "graduated");
    assert.equal(found.certificate.studentName, "Student Number1");
    assert.equal(found.certificate.admissionNumber, undefined);
    assert.equal((await verify("GRD-1999-00001")).found, false);
    const revoke = (reason) =>
      api("/graduation/commands", { operationId: randomUUID(), action: "graduation.revoke", input: { id: certificate.graduationId, reason } });
    await refused(revoke(""), 400, "GRADUATION_INVALID_REASON");
    await ok(revoke("Results entered for the wrong student"));
    await refused(revoke("Again"), 409, "GRADUATION_ALREADY_REVOKED");
    assert.equal((await verify(certificate.certificateNumber)).certificate.status, "revoked");
    assert.equal((await ok(api("/alumni"))).rows.length, 1);
    // A revoked certificate brings the student back to Students.
    const back = await ok(api("/student-directory", null, owner, as("admin", "true"), { status: "all" }));
    assert.deepEqual(back.rows.map((r) => r.id).sort(), [s1.studentId, s3.studentId].sort());
    assert.equal((await ok(api("/my-certificates", null, student1, as("student")))).certificates.length, 0);
    await ok(results(s1.studentId, { [theory]: 75, [practical]: 90 }));
  });

  await t.test("the dashboard and reports show live figures", async () => {
    const d = await ok(api("/dashboard"));
    assert.equal(d.counts.students, 3);
    assert.equal(d.counts.admittedThisMonth, 3);
    assert.equal(d.counts.cohorts, 1);
    assert.equal(d.counts.graduates, 1);
    assert.equal(d.fees.paidMinor, "7000000");
    assert.equal(d.fees.balanceMinor, "3500000");
    assert.equal(d.fees.months.length, 6);
    assert.ok(d.activity.some((a) => a.event === "student.graduated" && a.subject === "Student Number2"));
    const r = await ok(api("/reports"));
    assert.equal(r.fees.byCourse[0].students, 3);
    assert.equal(r.fees.owing.length, 1);
    assert.equal(r.results[0].complete, 2);
    assert.equal(r.results[0].average, (75 * 0.4 + 90 * 0.6 + 60) / 2);
    assert.equal(r.admissions.months.at(-1).admitted, 3);
    assert.equal(r.graduates[0].graduates, 1);
    await refused(api("/reports", null, student1, as("student")), 403);
  });
});

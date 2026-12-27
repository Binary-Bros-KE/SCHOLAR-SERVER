import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { admissionDay } from "../src/domain/admissions.js";

test("cohorts: one course per cohort, tutor and timetable, placement at admission, transfer and removal with history", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const service = createService(pool),
    password = "Scholar cohorts fixture password!";
  const a = await service.provision({ schoolName: "Cohort A", email: "a@cohort.test", name: "Owner A", password });
  const b = await service.provision({ schoolName: "Cohort B", email: "b@cohort.test", name: "Owner B", password });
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
    assert.equal(r.status, 200);
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const session = await (await fetch(base + "/web/session", { headers: { Cookie: cookie } })).json();
    return { cookie, csrf: session.csrfToken };
  }
  const owner = await login("a@cohort.test"),
    other = await login("b@cohort.test");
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
  const command = (action, input, extra = {}, auth = owner, school = a.schoolId) =>
    api("/cohorts/commands", { operationId: randomUUID(), action, input, ...extra }, auth, school);
  const detail = (id) => ok(api("/cohorts/detail", null, owner, a.schoolId, { id }));

  const profile = await ok(await api("/institution"));
  await ok(await api("/institution/commands", { operationId: randomUUID(), version: profile.version, profile: { ...profile.profile, abbreviation: "COH" } }));
  const course = async (name) => {
    const id = randomUUID();
    await ok(
      await api("/courses/commands", {
        operationId: randomUUID(),
        action: "course.create",
        subjectId: id,
        version: 0,
        input: { name, description: "", duration: "5 weeks", feeMinor: 3500000, color: "blue", exams: [{ id: randomUUID(), name: "Theory", weight: 100 }] },
      }),
    );
    return id;
  };
  const barista = await course("Professional Barista Course"),
    roasting = await course("Professional Roasting Course");
  // A tutor is an employee whose login has the tutor dashboard.
  const staff = await ok(await api("/staff"));
  const department = await ok(await api("/staff/commands", { operationId: randomUUID(), action: "department.create", input: { name: "Training" } }));
  const tutor = await ok(
    await api("/staff/commands", {
      operationId: randomUUID(),
      action: "employee.create",
      input: {
        firstName: "James",
        lastName: "Odhiambo",
        email: "james@cohort.test",
        departmentId: department.id,
        position: "Barista trainer",
        startDate: "2026-01-05",
        employmentType: "official",
        canAccess: true,
        roleId: staff.roles.find((r) => r.key === "tutor").id,
        password: "12345",
      },
    }),
  );
  const today = admissionDay();
  const cash = (await ok(api("/payment-methods"))).rows.find((m) => m.name === "Cash").id;
  let n = 0;
  const admit = (courseId, extra = {}) =>
    ok(
      api("/student-admissions/commands", {
        operationId: randomUUID(),
        admission: {
          courseId,
          admissionDate: today,
          cohortStartDate: "",
          upfrontFeeMinor: 0,
          paymentMethod: cash,
          transactionCode: "",
          firstName: "Student",
          lastName: "Number" + ++n,
          gender: "female",
          birthDate: "2001-04-12",
          religion: "",
          nationality: "Kenyan",
          email: `student${n}@cohort.test`,
          phone: "0712345678",
          nationalId: "ID" + (100000 + n),
          emergencyContact: { firstName: "Mary", lastName: "W", relation: "Mother", phone: "0722000111" },
          ...extra,
        },
      }),
    );
  const schedule = { label: "Morning", days: ["mon", "tue", "wed", "thu", "fri"], startTime: "08:00", endTime: "12:00" };
  const cohort = (patch = {}) => ({ name: "Morning Barista JAN", courseId: barista, tutorId: tutor.id, schedule, startDate: "2027-01-10", endDate: null, capacity: 3, ...patch });

  let morning, evening;
  await t.test("cohorts are validated and keep their course, tutor and timetable", async () => {
    await refused(await command("cohort.create", cohort({ schedule: { ...schedule, endTime: "07:00" } })), 400, "COHORT_INVALID_TIME");
    await refused(await command("cohort.create", cohort({ schedule: { ...schedule, days: [] } })), 400, "COHORT_INVALID_DAYS");
    await refused(await command("cohort.create", cohort({ tutorId: randomUUID() })), 400, "COHORT_INVALID_TUTOR");
    morning = await ok(await command("cohort.create", cohort()));
    await refused(await command("cohort.create", cohort({ name: "morning barista jan" })), 409, "COHORT_NAME_TAKEN");
    evening = await ok(await command("cohort.create", cohort({ name: "Evening Barista JAN", tutorId: null, schedule: { label: "Evening", days: ["sat", "mon"], startTime: "17:00", endTime: "20:00" }, capacity: null })));
    const list = await ok(await api("/cohorts"));
    assert.deepEqual(list.rows.map((r) => r.name), ["Evening Barista JAN", "Morning Barista JAN"]);
    const m = list.rows.find((r) => r.id === morning.id);
    assert.equal(m.tutorName, "James Odhiambo");
    assert.equal(m.courseName, "Professional Barista Course");
    assert.deepEqual(list.rows.find((r) => r.id === evening.id).schedule.days, ["mon", "sat"], "Days are kept in week order");
    assert.deepEqual(list.tutors.map((x) => x.name), ["James Odhiambo"]);
    await refused(await api("/cohorts", null, other, a.schoolId), 403);
  });

  let first, second, roaster;
  await t.test("admission can place a student in a cohort of the same course, or leave it for later", async () => {
    first = await admit(barista, { cohortId: morning.id });
    assert.equal(first.cohort, "Morning Barista JAN");
    await assert.rejects(admit(barista, { cohortId: randomUUID() }));
    second = await admit(barista);
    assert.equal(second.cohort, null);
    roaster = await admit(roasting);
    const wrong = await api("/student-admissions/commands", {
      operationId: randomUUID(),
      admission: {
        courseId: roasting, admissionDate: today, cohortStartDate: "", upfrontFeeMinor: 0, paymentMethod: cash, transactionCode: "",
        firstName: "Wrong", lastName: "Course", gender: "male", birthDate: "2000-01-01", religion: "", nationality: "", email: "wrong@cohort.test",
        phone: "0712345678", nationalId: "ID999999", emergencyContact: { firstName: "A", lastName: "B", relation: "C", phone: "0722000111" },
        cohortId: morning.id,
      },
    });
    await refused(wrong, 409, "COHORT_DIFFERENT_COURSE");
    const stats = (await ok(await api("/cohorts"))).stats;
    assert.equal(stats.placed, 1);
    assert.equal(stats.unplaced, 2);
  });

  await t.test("students join only cohorts of their course, once, within capacity", async () => {
    const candidates = await ok(await api("/cohorts/candidates", null, owner, a.schoolId, { id: morning.id }));
    assert.deepEqual(candidates.rows.map((r) => r.id), [second.studentId], "Only unplaced students of the course are offered");
    await refused(await command("member.add", { studentIds: [roaster.studentId] }, { id: morning.id, version: 1 }), 409, "COHORT_STUDENT_NOT_IN_COURSE");
    await refused(await command("member.add", { studentIds: [first.studentId] }, { id: morning.id, version: 1 }), 409, "COHORT_ALREADY_MEMBER");
    await refused(await command("member.add", { studentIds: [first.studentId] }, { id: evening.id, version: 1 }), 409, "COHORT_STUDENT_IN_OTHER_COHORT");
    await ok(await command("member.add", { studentIds: [second.studentId] }, { id: morning.id, version: 1 }));
    const third = await admit(barista);
    const fourth = await admit(barista);
    await ok(await command("member.add", { studentIds: [third.studentId] }, { id: morning.id, version: 1 }));
    await refused(await command("member.add", { studentIds: [fourth.studentId] }, { id: morning.id, version: 1 }), 409, "COHORT_FULL");
    const d = await detail(morning.id);
    assert.equal(d.members.length, 3);
    assert.deepEqual(d.siblings.map((x) => x.id), [evening.id]);
  });

  await t.test("transfer and removal keep history; the tutor can change", async () => {
    await ok(await command("member.transfer", { studentId: second.studentId, toCohortId: evening.id }, { id: morning.id }));
    await ok(await command("member.remove", { studentId: first.studentId }, { id: morning.id }));
    const d = await detail(morning.id);
    assert.equal(d.members.length, 1);
    assert.deepEqual(
      d.history.map((h) => [h.leftReason, h.transferredTo]).sort(),
      [["removed", null], ["transferred", "Evening Barista JAN"]],
    );
    assert.equal((await detail(evening.id)).members[0].id, second.studentId);
    // A removed student can be placed again.
    await ok(await command("member.add", { studentIds: [first.studentId] }, { id: evening.id }));
    const current = (await detail(morning.id)).cohort;
    // The course is fixed after creation, because members must belong to it.
    await refused(await command("cohort.update", { ...cohort({ courseId: roasting }) }, { id: morning.id, version: current.version }), 400, "INVALID_INPUT");
    const { courseId, ...editable } = cohort({ tutorId: null, name: "Morning Barista JAN (A)" });
    await ok(await command("cohort.update", editable, { id: morning.id, version: current.version }));
    await refused(await command("cohort.update", editable, { id: morning.id, version: current.version }), 409, "STALE_COHORT");
    assert.equal((await detail(morning.id)).cohort.tutorName, null);
    void courseId;
  });

  await t.test("archive, restore and delete; other institutions see nothing", async () => {
    let m = (await detail(morning.id)).cohort;
    await refused(await command("cohort.delete", {}, { id: morning.id, version: m.version }), 409, "COHORT_HAS_STUDENTS");
    await ok(await command("cohort.archive", {}, { id: morning.id, version: m.version }));
    assert.equal((await ok(await api("/cohorts", null, owner, a.schoolId, { status: "archived" }))).rows[0].id, morning.id);
    const spare = await admit(barista);
    await refused(await command("member.add", { studentIds: [spare.studentId] }, { id: morning.id }), 409, "COHORT_ARCHIVED");
    m = (await detail(morning.id)).cohort;
    await ok(await command("cohort.restore", {}, { id: morning.id, version: m.version }));
    const empty = await ok(await command("cohort.create", cohort({ name: "Weekend Barista", capacity: null })));
    await ok(await command("cohort.delete", {}, { id: empty.id, version: 1 }));
    await refused(await api("/cohorts/detail", null, other, b.schoolId, { id: morning.id }), 404, "COHORT_NOT_FOUND");
    assert.deepEqual((await ok(await api("/cohorts", null, other, b.schoolId))).rows, []);
  });
});

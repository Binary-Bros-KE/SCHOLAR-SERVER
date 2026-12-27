import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";

test(
  "courses: exam schemes, enrollment, weighted grading and tenant boundaries",
  { timeout: 120000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar courses fixture password!";
    const a = await service.provision({ schoolName: "Courses A", email: "a@courses.test", name: "Owner A", password });
    const b = await service.provision({ schoolName: "Courses B", email: "b@courses.test", name: "Owner B", password });
    async function student(schoolId, firstName, admissionNumber, active = true) {
      const id = randomUUID();
      await pool.query(
        "INSERT INTO sync_records(school_id,entity_type,entity_id,version,payload) VALUES($1,'student',$2,1,$3)",
        [schoolId, id, { firstName, lastName: "Test", admissionNumber, active }],
      );
      return id;
    }
    const amina = await student(a.schoolId, "Amina", "A-001"),
      brian = await student(a.schoolId, "Brian", "A-002"),
      inactive = await student(a.schoolId, "Inactive", "A-003", false),
      foreign = await student(b.schoolId, "Foreign", "B-001");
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
    const owner = await login("a@courses.test"),
      other = await login("b@courses.test");
    function api(path, body, auth = owner, school = a.schoolId) {
      const q = new URLSearchParams({ schoolId: school, legacy: "true", workspace: "admin" });
      return fetch(base + "/web/courses" + path + (path.includes("?") ? "&" : "?") + q, {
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
    const command = (action, subjectId, version, input) => ({
      operationId: randomUUID(),
      action,
      subjectId,
      version,
      input,
    });
    const theory = randomUUID(),
      espresso = randomUUID(),
      filter = randomUUID();
    const barista = {
      name: "Professional Barista Course",
      description: "Espresso, milk and filter brewing.",
      duration: "5 weeks",
      feeMinor: 3500000,
      color: "blue",
      exams: [
        { id: theory, name: "Theory", weight: 40 },
        { id: espresso, name: "Espresso", weight: 35 },
        { id: filter, name: "Filter", weight: 25 },
      ],
    };
    const courseId = randomUUID();

    await t.test("courses are created with their own exam scheme", async () => {
      assert.deepEqual((await ok(await api(""))).courses, []);
      // Exam weights are independent and need not total 100%.
      const uneven = (await ok(await api("/commands", command("course.create", randomUUID(), 0, { ...barista, name: "Specialty Coffee Course", exams: [{ id: randomUUID(), name: "Theory", weight: 100 }, { id: randomUUID(), name: "Espresso", weight: 84 }, { id: randomUUID(), name: "Filter", weight: 75 }] })))).course;
      assert.deepEqual(uneven.exams.map((e) => e.weight), [100, 84, 75]);
      const create = command("course.create", courseId, 0, barista);
      const created = await ok(await api("/commands", create));
      assert.equal(created.course.version, 1);
      assert.deepEqual(created.course.exams.map((e) => [e.name, e.weight]), [["Theory", 40], ["Espresso", 35], ["Filter", 25]]);
      assert.equal((await ok(await api("/commands", create))).replayed, true);
      await refused(await api("/commands", command("course.create", randomUUID(), 0, { ...barista, name: "professional barista course" })), 409, "COURSE_NAME_TAKEN");
      const list = await ok(await api(""));
      assert.equal(list.canManage, true);
      assert.equal(list.courses[0].name, "Professional Barista Course");
      assert.equal(list.courses[0].feeMinor, 3500000);
    });

    let aminaEnrollment, brianEnrollment;
    await t.test("only active students of the same institution can be enrolled, once", async () => {
      const candidates = (await ok(await api("/students?courseId=" + courseId))).students.map((s) => s.id);
      assert.deepEqual(new Set(candidates), new Set([amina, brian]));
      aminaEnrollment = (await ok(await api("/commands", command("enrollment.create", randomUUID(), 0, { courseId, studentId: amina })))).enrollment;
      brianEnrollment = (await ok(await api("/commands", command("enrollment.create", randomUUID(), 0, { courseId, studentId: brian })))).enrollment;
      assert.deepEqual(aminaEnrollment.grade, { recorded: 0, total: 3, complete: false, finalScore: null, provisionalScore: null });
      await refused(await api("/commands", command("enrollment.create", randomUUID(), 0, { courseId, studentId: amina })), 409, "COURSE_ALREADY_ENROLLED");
      await refused(await api("/commands", command("enrollment.create", randomUUID(), 0, { courseId, studentId: inactive })), 409, "COURSE_STUDENT_UNAVAILABLE");
      await refused(await api("/commands", command("enrollment.create", randomUUID(), 0, { courseId, studentId: foreign })), 409, "COURSE_STUDENT_UNAVAILABLE");
      assert.deepEqual((await ok(await api("/students?courseId=" + courseId))).students, []);
    });

    await t.test("results are limited to the course exams and weighted into a final grade", async () => {
      await refused(await api("/commands", command("results.save", aminaEnrollment.id, aminaEnrollment.version, { scores: { [randomUUID()]: 80 } })), 400, "COURSE_EXAM_NOT_IN_SCHEME");
      await refused(await api("/commands", command("results.save", aminaEnrollment.id, aminaEnrollment.version, { scores: { [theory]: 101 } })), 400, "COURSE_SCORE_INVALID");
      const partial = (await ok(await api("/commands", command("results.save", aminaEnrollment.id, aminaEnrollment.version, { scores: { [theory]: 100, [filter]: 75 } })))).enrollment;
      assert.equal(partial.grade.complete, false);
      assert.equal(partial.grade.provisionalScore, 90.38);
      await refused(await api("/commands", command("results.save", aminaEnrollment.id, aminaEnrollment.version, { scores: { [espresso]: 84 } })), 409, "STALE_COURSE");
      aminaEnrollment = (await ok(await api("/commands", command("results.save", aminaEnrollment.id, partial.version, { scores: { [espresso]: 84 } })))).enrollment;
      assert.deepEqual(aminaEnrollment.results, { [theory]: 100, [espresso]: 84, [filter]: 75 });
      assert.equal(aminaEnrollment.grade.finalScore, 88.15);
      const detail = await ok(await api("/detail/" + courseId));
      assert.equal(detail.course.enrolled, 2);
      assert.equal(detail.course.completed, 1);
      assert.equal(detail.enrollments.find((e) => e.id === aminaEnrollment.id).student.name, "Amina Test");
    });

    await t.test("changing weights regrades students; exams with results cannot be removed", async () => {
      let current = (await ok(await api("/detail/" + courseId))).course;
      const reweighted = { ...barista, exams: barista.exams.map((e) => ({ ...e, weight: { [theory]: 20, [espresso]: 50, [filter]: 30 }[e.id] })) };
      current = (await ok(await api("/commands", command("course.update", courseId, current.version, reweighted)))).course;
      const regraded = (await ok(await api("/detail/" + courseId))).enrollments.find((e) => e.id === aminaEnrollment.id);
      assert.equal(regraded.grade.finalScore, 84.5); // 100×20% + 84×50% + 75×30%
      await refused(await api("/commands", command("course.update", courseId, current.version, { ...barista, exams: [{ id: theory, name: "Theory", weight: 60 }, { id: espresso, name: "Espresso", weight: 40 }] })), 409, "COURSE_EXAM_HAS_RESULTS");
      const practical = randomUUID();
      current = (await ok(await api("/commands", command("course.update", courseId, current.version, { ...barista, exams: [...barista.exams.map((e) => ({ ...e, weight: 25 })), { id: practical, name: "Latte art", weight: 25 }] })))).course;
      const added = (await ok(await api("/detail/" + courseId))).enrollments.find((e) => e.id === aminaEnrollment.id);
      assert.equal(added.grade.complete, false);
      assert.equal(added.grade.total, 4);
      // Brian has no results yet, so his scheme can shrink freely.
      current = (await ok(await api("/commands", command("course.update", courseId, current.version, barista)))).course;
      assert.equal(current.exams.length, 3);
    });

    await t.test("withdrawal, archiving and restore keep history", async () => {
      brianEnrollment = (await ok(await api("/commands", command("enrollment.withdraw", brianEnrollment.id, brianEnrollment.version, null)))).enrollment;
      assert.equal(brianEnrollment.status, "withdrawn");
      await refused(await api("/commands", command("results.save", brianEnrollment.id, brianEnrollment.version, { scores: { [theory]: 50 } })), 409, "COURSE_ENROLLMENT_INACTIVE");
      let current = (await ok(await api("/detail/" + courseId))).course;
      current = (await ok(await api("/commands", command("course.archive", courseId, current.version, null)))).course;
      assert.equal(current.status, "archived");
      await refused(await api("/commands", command("enrollment.create", randomUUID(), 0, { courseId, studentId: brian })), 409, "COURSE_ARCHIVED");
      current = (await ok(await api("/commands", command("course.restore", courseId, current.version, null)))).course;
      assert.equal(current.status, "active");
      const events = (await pool.query("SELECT event FROM audit_events WHERE school_id=$1 AND event LIKE 'course.%' ORDER BY sequence", [a.schoolId])).rows.map((r) => r.event);
      for (const e of ["course.created", "course.student-enrolled", "course.results-recorded", "course.updated", "course.student-withdrawn", "course.archived", "course.restored"])
        assert.ok(events.includes(e), e);
    });

    await t.test("another institution can neither see nor change these courses", async () => {
      await refused(await api("", null, other), 403);
      assert.deepEqual((await ok(await api("", null, other, b.schoolId))).courses, []);
      await refused(await api("/detail/" + courseId, null, other, b.schoolId), 404);
      await refused(await api("/commands", command("results.save", aminaEnrollment.id, aminaEnrollment.version, { scores: { [theory]: 0 } }), other, b.schoolId), 404);
      await refused(await api("/commands", command("enrollment.create", randomUUID(), 0, { courseId, studentId: foreign }), other, b.schoolId), 404);
    });
  },
);

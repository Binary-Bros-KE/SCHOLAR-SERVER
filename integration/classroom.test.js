import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { admissionDay } from "../src/domain/admissions.js";

test("classroom: tutors plan lessons, take attendance, set and mark quizzes and enter grades; students see only their own", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const service = createService(pool),
    password = "Scholar classroom fixture password!";
  const a = await service.provision({ schoolName: "Class A", email: "a@class.test", name: "Owner A", password });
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
  const owner = await login("a@class.test");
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
  await ok(api("/institution/commands", { operationId: randomUUID(), version: profile.version, profile: { ...profile.profile, abbreviation: "CLS" } }));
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
  const employee = (firstName, email) =>
    ok(
      api("/staff/commands", {
        operationId: randomUUID(),
        action: "employee.create",
        input: {
          firstName,
          lastName: "Tutor",
          email,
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
  const hassan = await employee("Hassan", "hassan@class.test");
  await employee("Other", "other@class.test");
  const schedule = { label: "Morning", days: ["mon", "tue", "wed", "thu", "fri"], startTime: "08:00", endTime: "12:00" };
  const cohort = await ok(
    api("/cohorts/commands", {
      operationId: randomUUID(),
      action: "cohort.create",
      input: { name: "Morning Barista", courseId, tutorId: hassan.id, schedule, startDate: null, endDate: null, capacity: null },
    }),
  );
  const cash = (await ok(api("/payment-methods"))).rows.find((m) => m.name === "Cash").id;
  const today = admissionDay();
  let n = 0;
  const admit = async () => {
    n++;
    const r = await ok(
      api("/student-admissions/commands", {
        operationId: randomUUID(),
        admission: {
          courseId,
          cohortId: cohort.id,
          admissionDate: today,
          cohortStartDate: "",
          upfrontFeeMinor: 0,
          paymentMethod: cash,
          transactionCode: "",
          firstName: "Student",
          lastName: "Number" + n,
          gender: "female",
          birthDate: "2001-04-12",
          religion: "",
          nationality: "Kenyan",
          email: `student${n}@class.test`,
          phone: "07123456" + String(n).padStart(2, "0"),
          nationalId: "ID" + (100000 + n),
          emergencyContact: { firstName: "Mary", lastName: "W", relation: "Mother", phone: "0722000111" },
        },
      }),
    );
    return { ...r, email: `student${n}@class.test`, phone: "07123456" + String(n).padStart(2, "0") };
  };
  const s1 = await admit(),
    s2 = await admit();
  const studentId = (s) => s.student?.id ?? s.studentId ?? s.id;
  const tutor = await login("hassan@class.test", "12345"),
    otherTutor = await login("other@class.test", "12345"),
    student = await login(s1.email, s1.phone),
    student2 = await login(s2.email, s2.phone);
  const T = as("tutor"),
    S = as("student");
  const tutorCommand = (action, input, extra = {}, auth = tutor) =>
    api("/classroom/commands", { operationId: randomUUID(), action, input, ...extra }, auth, T);
  const studentCommand = (action, input, auth = student) => api("/learning/commands", { operationId: randomUUID(), action, input }, auth, S);

  let lessonToday;
  await t.test("the tutor sees only their cohorts and plans lessons", async () => {
    const room = await ok(api("/classroom", null, tutor, T));
    assert.deepEqual(room.cohorts.map((c) => c.name), ["Morning Barista"]);
    assert.equal(room.cohorts[0].students, 2);
    assert.equal((await ok(api("/classroom", null, otherTutor, T))).cohorts.length, 0);
    await refused(api("/classroom/cohort", null, otherTutor, T, { id: cohort.id }), 404, "COHORT_NOT_FOUND");
    await refused(api("/classroom", null, student, T), 403);
    await refused(api("/classroom", null, owner, as("admin")), 403);
    await refused(tutorCommand("lesson.create", { cohortId: cohort.id, lessonDate: today, startTime: "10:00", endTime: "09:00" }), 400, "CLASSROOM_INVALID_TIME");
    lessonToday = await ok(tutorCommand("lesson.create", { cohortId: cohort.id, lessonDate: today, startTime: "08:00", endTime: "10:00", topic: "Espresso basics", notes: "Bring aprons" }));
    await refused(tutorCommand("lesson.create", { cohortId: cohort.id, lessonDate: today, startTime: "08:00", endTime: "10:00" }, {}, otherTutor), 404);
    const monday = (() => {
      const d = new Date(today + "T00:00:00Z");
      d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7));
      return d.toISOString().slice(0, 10);
    })();
    const fill = await ok(tutorCommand("lesson.fill", { cohortId: cohort.id, from: monday, weeks: 2 }));
    assert.equal(fill.created, 10, "Two weeks of Mon–Fri lessons");
    assert.equal((await ok(tutorCommand("lesson.fill", { cohortId: cohort.id, from: monday, weeks: 2 }))).created, 0, "Filling again adds nothing");
    const to = new Date(monday + "T00:00:00Z");
    to.setUTCDate(to.getUTCDate() + 13);
    const range = await ok(api("/classroom/lessons", null, tutor, T, { from: today, to: to.toISOString().slice(0, 10) }));
    assert.equal(range.lessons.length, 11);
    const future = range.lessons.at(-1);
    await refused(
      tutorCommand("attendance.save", { marks: { [studentId(s1)]: "present" } }, { id: future.id, version: future.version }),
      409,
      "LESSON_IN_FUTURE",
    );
    await ok(tutorCommand("lesson.update", { lessonDate: future.lessonDate, startTime: "08:00", endTime: "12:00", topic: "Milk texturing", notes: "", status: "planned" }, { id: future.id, version: future.version }));
    await ok(tutorCommand("lesson.delete", {}, { id: future.id, version: future.version + 1 }));
  });

  await t.test("attendance is taken per lesson and counts toward each student's rate", async () => {
    const lesson = await ok(api("/classroom/lesson", null, tutor, T, { id: lessonToday.id }));
    assert.equal(lesson.students.length, 2);
    assert.ok(lesson.students.every((x) => x.status === null));
    await refused(
      tutorCommand("attendance.save", { marks: { [randomUUID()]: "present" } }, { id: lessonToday.id, version: lesson.lesson.version }),
      409,
      "CLASSROOM_NOT_IN_COHORT",
    );
    await ok(
      tutorCommand("attendance.save", { marks: { [studentId(s1)]: "present", [studentId(s2)]: "absent" } }, { id: lessonToday.id, version: lesson.lesson.version }),
    );
    const after = await ok(api("/classroom/lesson", null, tutor, T, { id: lessonToday.id }));
    assert.equal(after.lesson.status, "taught");
    await refused(tutorCommand("lesson.delete", {}, { id: lessonToday.id, version: after.lesson.version }), 409, "LESSON_HAS_ATTENDANCE");
    const detail = await ok(api("/classroom/cohort", null, tutor, T, { id: cohort.id }));
    assert.deepEqual(detail.students.find((x) => x.id === studentId(s1)).attendance, { id: studentId(s1), attended: 1, recorded: 1 });
    const learning = await ok(api("/learning", null, student, S));
    assert.equal(learning.lessons.find((l) => l.id === lessonToday.id).attendance, "present");
    assert.equal(learning.attendance.attended, 1);
  });

  await t.test("quizzes: choice questions mark themselves, written answers are marked by the tutor, results show on release", async () => {
    const q1 = randomUUID(),
      q2 = randomUUID(),
      q3 = randomUUID();
    const questions = [
      { id: q1, type: "choice", prompt: "Ideal espresso extraction time?", points: 2, options: ["10 s", "25–30 s", "60 s"], answer: 1 },
      { id: q2, type: "truefalse", prompt: "Milk should boil.", points: 1, answer: false },
      { id: q3, type: "short", prompt: "Describe tamping.", points: 3, answer: "Level, firm pressure" },
    ];
    await refused(tutorCommand("quiz.create", { cohortId: cohort.id, title: "Bad", questions: [{ ...questions[0], answer: 5 }] }), 400, "CLASSROOM_INVALID_ANSWER");
    const quiz = await ok(tutorCommand("quiz.create", { cohortId: cohort.id, title: "Espresso check", instructions: "Answer all", questions }));
    // Drafts stay hidden from students.
    assert.equal((await ok(api("/learning", null, student, S))).quizzes.length, 0);
    await refused(api("/learning/quiz", null, student, S, { id: quiz.id }), 404);
    let view = await ok(api("/classroom/quiz", null, tutor, T, { id: quiz.id }));
    await ok(tutorCommand("quiz.publish", {}, { id: quiz.id, version: view.quiz.version }));
    const take = await ok(api("/learning/quiz", null, student, S, { id: quiz.id }));
    assert.ok(take.quiz.questions.every((q) => !("answer" in q)), "Answers stay hidden");
    assert.equal(take.quiz.isOpen, true);
    await ok(studentCommand("quiz.submit", { quizId: quiz.id, answers: { [q1]: 1, [q2]: false, [q3]: "Press level and firm." } }));
    await refused(studentCommand("quiz.submit", { quizId: quiz.id, answers: {} }), 409, "QUIZ_ALREADY_SUBMITTED");
    await ok(studentCommand("quiz.submit", { quizId: quiz.id, answers: { [q1]: 0 } }, student2));
    view = await ok(api("/classroom/quiz", null, tutor, T, { id: quiz.id }));
    assert.equal(view.submissions.length, 2);
    const mine = view.submissions.find((x) => x.studentId === studentId(s1)),
      theirs = view.submissions.find((x) => x.studentId === studentId(s2));
    assert.equal(mine.status, "submitted", "Waiting for the written answer to be marked");
    assert.equal(theirs.status, "marked", "Nothing written, so it marked itself");
    assert.equal(theirs.score, 0);
    await refused(tutorCommand("quiz.update", { title: "Changed", questions }, { id: quiz.id, version: view.quiz.version }), 409, "QUIZ_HAS_SUBMISSIONS");
    const sub = await ok(api("/classroom/submission", null, tutor, T, { id: mine.id }));
    assert.equal(sub.submission.marks[q1], 2);
    await refused(tutorCommand("submission.mark", { marks: { [q3]: 9 } }, { id: mine.id, version: sub.submission.version }), 400, "CLASSROOM_INVALID_MARKS");
    await ok(tutorCommand("submission.mark", { marks: { [q3]: 2 }, feedback: "Good, mention distribution." }, { id: mine.id, version: sub.submission.version }));
    let result = await ok(api("/learning/quiz", null, student, S, { id: quiz.id }));
    assert.equal(result.submission.status, "marked");
    assert.equal(result.submission.score, undefined, "Hidden until released");
    await ok(tutorCommand("quiz.release", { released: true }, { id: quiz.id, version: view.quiz.version }));
    result = await ok(api("/learning/quiz", null, student, S, { id: quiz.id }));
    assert.equal(result.submission.score, 5);
    assert.equal(result.submission.percent, 83.33);
    assert.equal(result.submission.feedback, "Good, mention distribution.");
    assert.equal(result.quiz.questions[0].answer, 1);
    const listed = (await ok(api("/learning", null, student, S))).quizzes[0];
    assert.equal(listed.score, 5);
    view = await ok(api("/classroom/quiz", null, tutor, T, { id: quiz.id }));
    await ok(tutorCommand("quiz.close", {}, { id: quiz.id, version: view.quiz.version }));
  });

  await t.test("timed quizzes: questions show from Start, the clock is kept on the server and late answers are refused", async () => {
    const question = { id: randomUUID(), type: "choice", prompt: "Grind for espresso?", points: 1, options: ["Fine", "Coarse"], answer: 0 };
    const create = (extra) => tutorCommand("quiz.create", { cohortId: cohort.id, title: "Timed check", questions: [question], ...extra });
    await refused(create({ timeLimitMinutes: 0 }), 400, "CLASSROOM_INVALID_TIME_LIMIT");
    await refused(create({ timeLimitMinutes: 1.5 }), 400, "CLASSROOM_INVALID_TIME_LIMIT");
    const publish = async (id) => {
      const draft = await ok(api("/classroom/quiz", null, tutor, T, { id }));
      await ok(tutorCommand("quiz.publish", {}, { id, version: draft.quiz.version }));
    };
    const timed = await ok(create({ timeLimitMinutes: 10 })),
      untimed = await ok(create({}));
    await publish(timed.id);
    await publish(untimed.id);
    await refused(studentCommand("quiz.start", { quizId: untimed.id }), 400, "QUIZ_NOT_TIMED");

    // Before Start the questions stay hidden and answers are refused.
    let view = await ok(api("/learning/quiz", null, student, S, { id: timed.id }));
    assert.equal(view.quiz.timeLimitMinutes, 10);
    assert.deepEqual(view.quiz.questions, []);
    assert.equal(view.attempt, null);
    await refused(studentCommand("quiz.submit", { quizId: timed.id, answers: { [question.id]: 0 } }), 409, "QUIZ_NOT_STARTED");

    // Starting twice keeps the first start.
    const started = await ok(studentCommand("quiz.start", { quizId: timed.id }));
    assert.equal(Date.parse(started.endsAt) - Date.parse(started.startedAt), 10 * 60000);
    assert.equal((await ok(studentCommand("quiz.start", { quizId: timed.id }))).startedAt, started.startedAt);
    view = await ok(api("/learning/quiz", null, student, S, { id: timed.id }));
    assert.equal(view.quiz.questions.length, 1);
    assert.equal(view.quiz.questions[0].answer, undefined, "answers stay hidden");
    assert.equal((await ok(api("/learning", null, student, S))).quizzes.find((q) => q.id === timed.id).startedAt, started.startedAt);

    // Answers sent just after time runs out still count; much later they are refused.
    await ok(studentCommand("quiz.start", { quizId: timed.id }, student2));
    const startedAgo = (who, minutes) =>
      pool.query("UPDATE quiz_attempts SET started_at=now()-make_interval(mins=>$3) WHERE school_id=$1 AND quiz_id=$2 AND student_id=$4", [
        a.schoolId,
        timed.id,
        minutes,
        studentId(who),
      ]);
    await startedAgo(s1, 11);
    await startedAgo(s2, 13);
    assert.equal((await ok(studentCommand("quiz.submit", { quizId: timed.id, answers: { [question.id]: 0 } }))).status, "marked");
    await refused(studentCommand("quiz.submit", { quizId: timed.id, answers: { [question.id]: 0 } }, student2), 409, "QUIZ_TIME_UP");
    const tutorView = await ok(api("/classroom/quiz", null, tutor, T, { id: timed.id }));
    assert.equal(tutorView.quiz.timeLimitMinutes, 10);
    assert.ok(tutorView.submissions[0].startedAt, "the tutor sees when the student started");
  });

  await t.test("grades use the course's weighted exams", async () => {
    await refused(
      tutorCommand("grades.save", { cohortId: cohort.id, rows: [{ studentId: studentId(s1), scores: { [randomUUID()]: 50 } }] }),
      400,
      "COURSE_EXAM_NOT_IN_SCHEME",
    );
    await ok(tutorCommand("grades.save", { cohortId: cohort.id, rows: [{ studentId: studentId(s1), scores: { [theory]: 70, [practical]: 90 } }, { studentId: studentId(s2), scores: { [theory]: 55 } }] }));
    const detail = await ok(api("/classroom/cohort", null, tutor, T, { id: cohort.id }));
    const g1 = detail.students.find((x) => x.id === studentId(s1)).grade.grade;
    assert.equal(g1.finalScore, 82);
    assert.equal(detail.students.find((x) => x.id === studentId(s2)).grade.grade.complete, false);
    const learning = await ok(api("/learning", null, student, S));
    assert.equal(learning.results[0].grade.finalScore, 82);
    assert.deepEqual(learning.results[0].exams.map((e) => e.score), [70, 90]);
    // The admin course page reads the same results.
    const course = await ok(api("/courses/detail/" + courseId, null, owner));
    assert.equal(course.enrollments.find((e) => e.student.id === studentId(s1)).grade.finalScore, 82);
  });

  await t.test("everyone can change their own name and password", async () => {
    const me = await ok(api("/profile", null, tutor, T));
    assert.equal(me.email, "hassan@class.test");
    assert.equal(me.workspace, "tutor");
    await refused(api("/profile/commands", { action: "password.change", input: { currentPassword: "wrong", newPassword: "54321" } }, tutor, T), 400, "PROFILE_WRONG_PASSWORD");
    await refused(api("/profile/commands", { action: "password.change", input: { currentPassword: "12345", newPassword: "123" } }, tutor, T), 400, "PASSWORD_TOO_SHORT");
    await ok(api("/profile/commands", { action: "password.change", input: { currentPassword: "12345", newPassword: "2468" + "0" } }, tutor, T));
    await login("hassan@class.test", "24680");
    await ok(api("/profile/commands", { action: "profile.update", input: { name: "Hassan  Ali" } }, student, S));
    assert.equal((await ok(api("/profile", null, student, S))).name, "Hassan Ali");
  });
});

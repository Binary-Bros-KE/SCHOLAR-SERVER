import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { postgresFixture } from "./postgres-fixture.js";
import { frontendDir, frontendVite } from "./frontend.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { admissionDay } from "../src/domain/admissions.js";

// The whole student journey in a real browser: a student takes a quiz, the tutor enters
// results, the office clears the fees and graduates the cohort, the graduate appears in
// alumni and sees their certificate, and anyone can check the certificate number.
// Run with `npm run test:ui:journey` (SCHOLAR_JOURNEY_E2E=1); it needs Edge and the REACT app.
test("student journey: quiz, results, fees, graduation, alumni and certificate check", { timeout: 300000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const service = createService(pool),
    password = "Scholar journey fixture password!";
  const a = await service.provision({ schoolName: "Journey College", email: "owner@journey.test", name: "Grace Owner", password });
  const free = async () => {
    const socket = createServer();
    await new Promise((r) => socket.listen(0, "127.0.0.1", r));
    const port = socket.address().port;
    await new Promise((r) => socket.close(r));
    return port;
  };
  const webPort = await free(),
    origin = "http://127.0.0.1:" + webPort;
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
  const owner = await login("owner@journey.test");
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

  // Setup through the API: a course with two exams, a tutor, a cohort, one admitted student
  // with a deposit paid, and a published quiz.
  const profile = await ok(api("/institution"));
  await ok(api("/institution/commands", { operationId: randomUUID(), version: profile.version, profile: { ...profile.profile, abbreviation: "JRN" } }));
  const courseId = randomUUID();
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
          { id: randomUUID(), name: "Theory", weight: 40 },
          { id: randomUUID(), name: "Practical", weight: 60 },
        ],
      },
    }),
  );
  const staff = await ok(api("/staff"));
  const department = await ok(api("/staff/commands", { operationId: randomUUID(), action: "department.create", input: { name: "Training" } }));
  const tutorEmployee = await ok(
    api("/staff/commands", {
      operationId: randomUUID(),
      action: "employee.create",
      input: {
        firstName: "Hassan",
        lastName: "Tutor",
        email: "hassan@journey.test",
        departmentId: department.id,
        position: "Trainer",
        startDate: "2026-01-05",
        employmentType: "official",
        canAccess: true,
        roleId: staff.roles.find((r) => r.key === "tutor").id,
        password,
      },
    }),
  );
  const schedule = { label: "Morning", days: ["mon", "tue", "wed", "thu", "fri"], startTime: "08:00", endTime: "12:00" };
  const cohort = await ok(
    api("/cohorts/commands", {
      operationId: randomUUID(),
      action: "cohort.create",
      input: { name: "Morning Barista", courseId, tutorId: tutorEmployee.id, schedule, startDate: null, endDate: null, capacity: null },
    }),
  );
  const cash = (await ok(api("/payment-methods"))).rows.find((m) => m.name === "Cash").id;
  const student = { email: "amina@journey.test", phone: "0712345601", name: "Amina Wanjiru" };
  await ok(
    api("/student-admissions/commands", {
      operationId: randomUUID(),
      admission: {
        courseId,
        cohortId: cohort.id,
        admissionDate: admissionDay(),
        cohortStartDate: "",
        upfrontFeeMinor: 1000000,
        paymentMethod: cash,
        transactionCode: "",
        firstName: "Amina",
        lastName: "Wanjiru",
        gender: "female",
        birthDate: "2001-04-12",
        religion: "",
        nationality: "Kenyan",
        email: student.email,
        phone: student.phone,
        nationalId: "ID100001",
        emergencyContact: { firstName: "Mary", lastName: "W", relation: "Mother", phone: "0722000111" },
      },
    }),
  );
  const tutor = await login("hassan@journey.test");
  const tutorCommand = (action, input, extra = {}) =>
    api("/classroom/commands", { operationId: randomUUID(), action, input, ...extra }, tutor, as("tutor"));
  const quiz = await ok(
    tutorCommand("quiz.create", {
      cohortId: cohort.id,
      title: "Espresso check",
      instructions: "Answer the question",
      timeLimitMinutes: 5,
      questions: [{ id: randomUUID(), type: "choice", prompt: "Ideal espresso extraction time?", points: 2, options: ["10 s", "25–30 s", "60 s"], answer: 1 }],
    }),
  );
  const draft = await ok(api("/classroom/quiz", null, tutor, as("tutor"), { id: quiz.id }));
  await ok(tutorCommand("quiz.publish", {}, { id: quiz.id, version: draft.quiz.version }));
  const slug = (await pool.query("SELECT slug FROM schools WHERE id=$1", [a.schoolId])).rows[0].slug;

  await t.test("in a real browser, on desktop and phone", { skip: process.env.SCHOLAR_JOURNEY_E2E !== "1" }, async () => {
    const child = spawn(process.execPath, [frontendVite("REACT"), "--host", "127.0.0.1", "--port", String(webPort)], {
      cwd: frontendDir("REACT"),
      env: { ...process.env, VITE_API_URL: base },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (c) => (output += c));
    child.stderr.on("data", (c) => (output += c));
    cleanup.push(async () => {
      if (child.exitCode === null) {
        child.kill();
        await new Promise((r) => child.once("exit", r));
      }
    });
    for (let n = 0; n < 100; n++) {
      try {
        if ((await fetch(origin)).ok) break;
      } catch {}
      if (child.exitCode !== null) throw new Error(output);
      if (n === 99) throw new Error("Vite did not start: " + output);
      await new Promise((r) => setTimeout(r, 100));
    }
    const { chromium, expect } = await import("@playwright/test");
    const browser = await chromium.launch({ channel: "msedge", headless: true });
    cleanup.push(() => browser.close());
    const evidence = resolve("dist/ui-review");
    await mkdir(evidence, { recursive: true });
    const errors = [];
    async function signIn(email, pass, width = 1440) {
      const context = await browser.newContext({ viewport: { width, height: 1000 } });
      const page = await context.newPage();
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin);
      await page.getByLabel("Email address").fill(email);
      await page.getByLabel("Password", { exact: true }).fill(pass);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
      const nav = page.locator("nav[aria-label='Main navigation']");
      await expect(nav).toBeAttached();
      const go = async (name) => {
        if (width < 760) await page.getByRole("button", { name: "Toggle navigation" }).click();
        await nav.getByRole("button", { name, exact: true }).click();
      };
      return { page, go, close: () => context.close() };
    }
    const fitsPhone = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

    // 1. The student takes the published five-minute quiz, on a phone: the questions show
    // once they start the clock.
    let s = await signIn(student.email, student.phone, 390);
    await s.go("Quizzes");
    await s.page.getByRole("button", { name: "Start", exact: true }).click();
    await expect(s.page.getByText("Ideal espresso extraction time?")).toHaveCount(0);
    await s.page.getByRole("button", { name: "Start quiz", exact: true }).click();
    await expect(s.page.getByRole("timer", { name: "Time left" })).toHaveText(/^[45]:\d\d$/);
    await s.page.getByRole("radiogroup", { name: "Question 1" }).getByText("25–30 s").click();
    await s.page.screenshot({ path: resolve(evidence, "journey-1-timed-quiz-phone.png") });
    await s.page.getByRole("button", { name: "Submit answers", exact: true }).click();
    await s.page.getByRole("alertdialog").getByRole("button", { name: "Submit", exact: true }).click();
    await expect(s.page.getByText("Submitted").first()).toBeVisible();
    assert.equal(await fitsPhone(s.page), true, "quizzes fit a phone");
    await s.page.screenshot({ path: resolve(evidence, "journey-1-quiz-phone.png"), fullPage: true });
    await s.close();

    // 2. The tutor enters the exam results.
    const t1 = await signIn("hassan@journey.test", password);
    await t1.go("Grades");
    await t1.page.getByLabel(`Theory score for ${student.name}`).fill("70");
    await t1.page.getByLabel(`Practical score for ${student.name}`).fill("90");
    await t1.page.getByRole("button", { name: "Save results", exact: true }).click();
    await expect(t1.page.getByRole("button", { name: "Save results", exact: true })).toBeDisabled();
    await t1.page.screenshot({ path: resolve(evidence, "journey-2-grades.png"), fullPage: true });
    await t1.close();

    // 3. The office records the rest of the fee.
    const o = await signIn("owner@journey.test", password);
    await o.go("Fees");
    const feeRow = o.page.locator("tr").filter({ hasText: student.name });
    await expect(feeRow).toContainText("KES 25,000.00");
    await feeRow.getByRole("button", { name: "Record payment", exact: true }).click();
    const payDialog = o.page.getByRole("dialog", { name: "Record payment" });
    await payDialog.getByRole("button", { name: "Full balance", exact: true }).click();
    await payDialog.getByLabel("Payment method").selectOption({ label: "Cash" });
    await payDialog.getByRole("button", { name: "Record payment", exact: true }).click();
    const statement = o.page.getByRole("dialog", { name: "Fee statement" });
    await expect(statement.getByText("Cleared", { exact: true })).toBeVisible();
    await statement.getByRole("button", { name: "Close" }).click();

    // 4. The office graduates the student from the cohort.
    await o.go("Graduation");
    await o.page.getByRole("button", { name: /Morning Barista/ }).first().click();
    await o.page.getByLabel(`Graduate ${student.name}`).check();
    await o.page.getByRole("button", { name: "Graduate 1 student", exact: true }).click();
    await o.page.getByRole("alertdialog").getByRole("button", { name: "Graduate", exact: true }).click();
    const number = `JRN-${admissionDay().slice(0, 4)}-00001`;
    await expect(o.page.getByText(number).first()).toBeVisible();
    await o.page.screenshot({ path: resolve(evidence, "journey-4-graduation.png"), fullPage: true });

    // 5. The graduate is in alumni, with their certificate.
    await o.go("Alumni");
    const alumniRow = o.page.locator("tr").filter({ hasText: student.name });
    await alumniRow.getByRole("button", { name: "Certificate", exact: true }).click();
    await expect(o.page.getByRole("article", { name: `Certificate ${number}` })).toBeVisible();
    await o.page.screenshot({ path: resolve(evidence, "journey-5-certificate.png"), fullPage: true });
    await o.close();

    // 6. The student sees the certificate and cleared fees, on a phone.
    s = await signIn(student.email, student.phone, 390);
    await s.go("Results");
    await s.page.getByRole("button", { name: "View certificate", exact: true }).click();
    await expect(s.page.getByRole("article", { name: `Certificate ${number}` })).toBeVisible();
    await s.page.screenshot({ path: resolve(evidence, "journey-6-student-certificate-phone.png"), fullPage: true });
    await s.page.getByRole("button", { name: "Close" }).click();
    await s.go("Fees");
    await expect(s.page.getByText("Fully paid")).toBeVisible();
    assert.equal(await fitsPhone(s.page), true, "fees fit a phone");
    await s.close();

    // 7. Anyone with the number can check the certificate, without signing in.
    const publicPage = await browser.newPage();
    await publicPage.goto(`${origin}/verify/${slug}`);
    await publicPage.getByLabel("Certificate number").fill(number);
    await publicPage.getByRole("button", { name: "Check", exact: true }).click();
    await expect(publicPage.getByText("Valid certificate")).toBeVisible();
    await expect(publicPage.getByText(student.name)).toBeVisible();
    await publicPage.screenshot({ path: resolve(evidence, "journey-7-verify.png"), fullPage: true });
    await publicPage.close();
    assert.deepEqual(errors, []);
  });
});

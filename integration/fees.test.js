import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { admissionDay } from "../src/domain/admissions.js";

test("fees: balances, recording and cancelling payments, and the student's own statement", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const service = createService(pool),
    password = "Scholar classroom fixture password!";
  const a = await service.provision({ schoolName: "Fees A", email: "a@fees.test", name: "Owner A", password });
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
  const owner = await login("a@fees.test");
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
  await ok(api("/institution/commands", { operationId: randomUUID(), version: profile.version, profile: { ...profile.profile, abbreviation: "FEE" } }));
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
  const department = await ok(api("/staff/commands", { operationId: randomUUID(), action: "department.create", input: { name: "Accounts" } }));
  await ok(
    api("/staff/commands", {
      operationId: randomUUID(),
      action: "employee.create",
      input: {
        firstName: "Faith",
        lastName: "Accountant",
        email: "faith@fees.test",
        departmentId: department.id,
        position: "Accountant",
        startDate: "2026-01-05",
        employmentType: "official",
        canAccess: true,
        roleId: staff.roles.find((r) => r.key === "accountant").id,
        password: "12345",
      },
    }),
  );
  const methods = (await ok(api("/payment-methods"))).rows;
  const cash = methods.find((m) => m.name === "Cash").id,
    mpesa = methods.find((m) => m.name === "M-PESA").id;
  const today = admissionDay();
  let n = 0;
  const admit = async (deposit) => {
    n++;
    const r = await ok(
      api("/student-admissions/commands", {
        operationId: randomUUID(),
        admission: {
          courseId,
          cohortId: null,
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
          email: `student${n}@fees.test`,
          phone: "07123456" + String(n).padStart(2, "0"),
          nationalId: "ID" + (100000 + n),
          emergencyContact: { firstName: "Mary", lastName: "W", relation: "Mother", phone: "0722000111" },
        },
      }),
    );
    return { ...r, email: `student${n}@fees.test`, phone: "07123456" + String(n).padStart(2, "0") };
  };
  const s1 = await admit(1000000),
    s2 = await admit(0);
  const accountant = await login("faith@fees.test", "12345"),
    student = await login(s1.email, s1.phone);
  const A = as("admin"),
    record = (input, auth = owner, ctx = as("admin", "true")) => api("/fees/commands", { operationId: randomUUID(), action: "payment.record", input }, auth, ctx);

  await t.test("balances start from the course fee less the deposit paid at admission", async () => {
    const list = await ok(api("/fees"));
    assert.equal(list.stats.students, 2);
    assert.equal(list.stats.feeMinor, "7000000");
    assert.equal(list.stats.paidMinor, "1000000");
    assert.equal(list.stats.balanceMinor, "6000000");
    assert.equal(list.rows[0].id, s2.studentId, "the largest balance first");
    assert.equal(list.rows.find((r) => r.id === s1.studentId).balanceMinor, "2500000");
    assert.equal((await ok(api("/fees", null, owner, as("admin", "true"), { filter: "cleared" }))).rows.length, 0);
    const statement = await ok(api("/fees/statement", null, owner, as("admin", "true"), { id: s1.studentId }));
    assert.equal(statement.payments.length, 1);
    assert.match(statement.payments[0].number, /^RCP-/);
  });

  await t.test("payments are recorded with a receipt and cannot exceed the balance", async () => {
    await refused(record({ studentId: s1.studentId, amountMinor: 2500001, paymentMethodId: cash, paidOn: today }), 409, "FEE_EXCEEDS_BALANCE");
    await refused(record({ studentId: s1.studentId, amountMinor: 500000, paymentMethodId: mpesa, paidOn: today }), 400, "PAYMENT_REFERENCE_REQUIRED");
    await refused(record({ studentId: s1.studentId, amountMinor: 500000, paymentMethodId: cash, paidOn: "2999-01-01" }), 400, "FEE_INVALID_DATE");
    const operationId = randomUUID(),
      input = { studentId: s1.studentId, amountMinor: 500000, paymentMethodId: mpesa, reference: "sgh7 12kd", paidOn: today, note: "" };
    const paid = await ok(api("/fees/commands", { operationId, action: "payment.record", input }, accountant, A));
    assert.match(paid.receiptNumber, /^RCP-/);
    assert.equal(paid.balanceMinor, "2000000");
    assert.equal((await ok(api("/fees/commands", { operationId, action: "payment.record", input }, accountant, A))).replayed, true);
    await refused(record({ ...input, amountMinor: 100 }), 409, "FINANCE_DUPLICATE_PAYMENT");
    // Cash has no reference of its own, so repeated cash payments do not collide.
    await ok(record({ studentId: s1.studentId, amountMinor: 1000000, paymentMethodId: cash, paidOn: today }));
    await ok(record({ studentId: s1.studentId, amountMinor: 1000000, paymentMethodId: cash, paidOn: today }));
    const after = await ok(api("/fees/statement", null, owner, as("admin", "true"), { id: s1.studentId }));
    assert.equal(after.student.balanceMinor, "0");
    assert.equal((await ok(api("/fees", null, owner, as("admin", "true"), { filter: "cleared" }))).rows[0].id, s1.studentId);
    const txns = await ok(api("/transactions"));
    assert.equal(txns.stats.inMinor, "3500000");
  });

  await t.test("only a super admin cancels a payment, and the balance comes back", async () => {
    const statement = await ok(api("/fees/statement", null, owner, as("admin", "true"), { id: s1.studentId }));
    const mpesaPayment = statement.payments.find((p) => p.reference === "SGH712KD");
    const cancel = (auth, ctx, reason = "Wrong student") =>
      api("/fees/commands", { operationId: randomUUID(), action: "payment.cancel", input: { paymentId: mpesaPayment.paymentId, reason } }, auth, ctx);
    await refused(cancel(accountant, A), 403);
    await refused(cancel(owner, as("admin", "true"), " "), 400, "FEE_INVALID_REASON");
    await ok(cancel(owner, as("admin", "true")));
    await refused(cancel(owner, as("admin", "true")), 409, "FINANCE_ALREADY_REVERSED");
    const after = await ok(api("/fees/statement", null, owner, as("admin", "true"), { id: s1.studentId }));
    assert.equal(after.student.balanceMinor, "500000");
    assert.equal(after.payments.find((p) => p.paymentId === mpesaPayment.paymentId).status, "cancelled");
  });

  await t.test("students see only their own fees; others are refused", async () => {
    const mine = await ok(api("/my-fees", null, student, as("student")));
    assert.equal(mine.student.id, s1.studentId);
    assert.equal(mine.student.balanceMinor, "500000");
    assert.equal(mine.payments[0].cancelReason, undefined);
    await refused(api("/fees", null, student, as("student")), 403);
    await refused(api("/my-fees", null, accountant, A), 403);
    await refused(record({ studentId: s2.studentId, amountMinor: 100, paymentMethodId: cash, paidOn: today }, student, as("student")), 403);
  });

  await t.test("discounts lower the fee; a plan shows what is overdue", async () => {
    const command = (action, input, auth = owner, ctx = as("admin", "true")) => api("/fees/commands", { operationId: randomUUID(), action, input }, auth, ctx);
    const day = (offset) => new Date(Date.parse(today + "T00:00:00Z") + offset * 86400000).toISOString().slice(0, 10);
    const statement = () => ok(api("/fees/statement", null, owner, as("admin", "true"), { id: s2.studentId }));
    // s2 owes the whole 35,000.
    await refused(command("discount.add", { studentId: s2.studentId, amountMinor: 500000, reason: "Sibling" }, accountant, A), 403);
    await refused(command("discount.add", { studentId: s2.studentId, amountMinor: 3500001, reason: "Too much" }), 409, "FEE_EXCEEDS_BALANCE");
    await refused(command("discount.add", { studentId: s2.studentId, amountMinor: 500000, reason: " " }), 400, "FEE_INVALID_REASON");
    const discount = await ok(command("discount.add", { studentId: s2.studentId, amountMinor: 500000, reason: "Sibling discount" }));
    assert.equal(discount.balanceMinor, "3000000");
    let s = await statement();
    assert.equal(s.student.courseFeeMinor, "3500000");
    assert.equal(s.student.discountMinor, "500000");
    assert.equal(s.student.feeMinor, "3000000");
    assert.equal(s.discounts[0].reason, "Sibling discount");

    // The plan must cover the fee after discounts, in date order.
    const plan = (instalments, auth, ctx) => command("plan.set", { studentId: s2.studentId, instalments }, auth, ctx);
    await refused(plan([{ dueOn: day(-10), amountMinor: 3500000 }]), 400, "FEE_PLAN_TOTAL");
    await refused(plan([{ dueOn: day(5), amountMinor: 1500000 }, { dueOn: day(5), amountMinor: 1500000 }]), 400, "FEE_PLAN_DATES");
    await ok(
      plan(
        [
          { dueOn: day(-10), amountMinor: 1000000 },
          { dueOn: day(-1), amountMinor: 1000000 },
          { dueOn: day(30), amountMinor: 1000000 },
        ],
        accountant,
        A,
      ),
    );
    await ok(record({ studentId: s2.studentId, amountMinor: 1500000, paymentMethodId: cash, paidOn: today }, accountant, A));
    s = await statement();
    assert.equal(s.student.overdueMinor, "500000");
    assert.equal(s.student.nextDueOn, day(-1));
    assert.deepEqual(
      s.instalments.map((x) => [x.status, x.paidMinor]),
      [
        ["paid", "1000000"],
        ["overdue", "500000"],
        ["upcoming", "0"],
      ],
    );
    const overdue = await ok(api("/fees", null, owner, as("admin", "true"), { filter: "overdue" }));
    assert.deepEqual(
      overdue.rows.map((r) => r.id),
      [s2.studentId],
    );
    assert.equal(overdue.stats.overdue, 1);

    // Cancelling the discount puts the amount back; overdue is capped by the fee.
    await refused(command("discount.cancel", { discountId: discount.discountId, reason: "Not a sibling" }, accountant, A), 403);
    await ok(command("discount.cancel", { discountId: discount.discountId, reason: "Not a sibling" }));
    await refused(command("discount.cancel", { discountId: discount.discountId, reason: "Again" }), 409, "FEE_DISCOUNT_CANCELLED");
    s = await statement();
    assert.equal(s.student.balanceMinor, "2000000");
    assert.equal(s.discounts[0].cancelReason, "Not a sibling");
    await ok(plan([]));
    s = await statement();
    assert.equal(s.instalments.length, 0);
    assert.equal(s.student.overdueMinor, "0");
    assert.equal(s.student.hasPlan, false);
  });
});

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

test(
  "public applications: tenant isolation, validation, retries, access and intake without enrollment",
  { timeout: 180000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar applications fixture password!";
    const a = await service.provision({
      schoolName: "Arobisca Training Center",
      email: "owner@apply.test",
      name: "Owner",
      password,
    });
    const b = await service.provision({
      schoolName: "Other School",
      email: "other@apply.test",
      name: "Other",
      password,
    });
    const slug = (
      await pool.query("SELECT slug FROM schools WHERE id=$1", [a.schoolId])
    ).rows[0].slug;
    const otherSlug = (
      await pool.query("SELECT slug FROM schools WHERE id=$1", [b.schoolId])
    ).rows[0].slug;
    const course = randomUUID(),
      otherCourse = randomUUID();
    for (const [schoolId, id, actor] of [
      [a.schoolId, course, a.userId],
      [b.schoolId, otherCourse, b.userId],
    ]) {
      const user =
        actor ??
        (
          await pool.query(
            "SELECT user_id FROM memberships WHERE school_id=$1",
            [schoolId],
          )
        ).rows[0].user_id;
      await pool.query(
        "INSERT INTO courses(school_id,id,payload,created_by) VALUES($1,$2,$3,$4)",
        [
          schoolId,
          id,
          { name: "Professional Barista Course", duration: "5 weeks" },
          user,
        ],
      );
    }
    const socket = createServer();
    await new Promise((r) => socket.listen(0, "127.0.0.1", r));
    const port = socket.address().port;
    await new Promise((r) => socket.close(r));
    const origin = "http://127.0.0.1:" + port,
      server = createApp({
        service,
        webOnly: true,
        webOrigin: origin,
        authLimit: 100,
      });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    const base = "http://127.0.0.1:" + server.address().port;
    const publicApi = (body, tenantSlug = slug, extra = {}) =>
      fetch(
        base +
          "/web/public/applications?" +
          new URLSearchParams({ slug: tenantSlug }),
        {
          method: body ? "POST" : "GET",
          headers: {
            Origin: origin,
            "Content-Type": "application/json",
            ...extra,
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
      );
    const form = await publicApi();
    assert.equal(form.status, 200);
    const options = await form.json();
    assert.equal(options.school.name, "Arobisca Training Center");
    assert.deepEqual(
      options.courses.map((c) => c.id),
      [course],
    );
    assert.equal(options.school.id, undefined);
    const input = {
      operationId: randomUUID(),
      courseId: course,
      firstName: "Amina",
      lastName: "Wanjiru",
      email: "amina@example.test",
      phone: "0712345678",
      birthDate: "2001-04-12",
      gender: "Female",
      nationality: "Kenyan",
      nationalId: "A1234567",
      religion: "Christian",
      address: "Nairobi, Kenya",
      qualification: "Secondary education / KCSE",
      grade: "B+",
      previousInstitution: "Example High School",
      completionYear: "2019",
      qualificationOther: "",
      intakeMonth: "January",
      intakeYear: String(new Date().getUTCFullYear() + 1),
      preferredStartDate: new Date().getUTCFullYear() + 1 + "-01-15",
      classTime: "Evening",
      classTimeOther: "After 5pm",
      trainingMode: "Physical classes",
      referralSources: ["Instagram", "Through a friend"],
      referralOther: "Jane recommended the course.",
      feePayer: "Parent / guardian",
      feePayerName: "Mary Wanjiru",
      feePayerPhone: "0722000111",
      feePayerEmail: "mary@example.test",
      feePayerOther: "Parent funded",
      nextOfKinName: "Mary Wanjiru",
      nextOfKinRelationship: "Mother",
      nextOfKinPhone: "0722000111",
      nextOfKinEmail: "mary@example.test",
      emergencyFirstName: "Joseph",
      emergencyLastName: "Wanjiru",
      emergencyRelationship: "Father",
      emergencyPhone: "0733000111",
      message: "Evening classes please.",
      consent: true,
      rulesAccepted: true,
      mediaConsent: false,
      website: "",
    };
    const [one, two] = await Promise.all([publicApi(input), publicApi(input)]);
    assert.equal(one.status, 201, await one.clone().text());
    assert.equal(two.status, 201);
    const receipt = await one.json();
    assert.deepEqual(await two.json(), receipt);
    assert.deepEqual(Object.keys(receipt), ["reference"]);
    assert.equal(
      (await publicApi({ ...input, lastName: "Changed" })).status,
      409,
    );
    for (const change of [
      { consent: false },
      { rulesAccepted: false },
      { mediaConsent: "yes" },
      { birthDate: "2020-02-31" },
      { birthDate: "2999-01-01" },
      // The intake year comes from the start date, which must fall within the next ten years.
      { preferredStartDate: new Date().getUTCFullYear() + 11 + "-01-15" },
      { preferredStartDate: "2001-01-01" },
      { emergencyPhone: "bad" },
      { referralSources: [] },
      { referralSources: ["Invalid"] },
      { qualification: "invalid" },
      { website: "spam" },
      { email: "invalid" },
      { message: "x".repeat(2001) },
      { schoolId: b.schoolId },
    ])
      assert.equal(
        (await publicApi({ ...input, ...change, operationId: randomUUID() }))
          .status,
        400,
      );
    assert.equal(
      (
        await publicApi({
          ...input,
          operationId: randomUUID(),
          courseId: otherCourse,
        })
      ).status,
      409,
    );
    assert.equal(
      (await publicApi(input, slug, { Origin: "https://untrusted.test" }))
        .status,
      403,
    );
    assert.equal(
      (
        await publicApi(null, slug, {
          "x-scholar-tenant-host": `${otherSlug}.localhost:${port}`,
          Origin: `http://${otherSlug}.localhost:${port}`,
        })
      ).status,
      403,
    );
    assert.equal((await publicApi(null, "missing-school")).status, 404);
    const q = new URLSearchParams({
      schoolId: a.schoolId,
      workspace: "admin",
      legacy: "true",
    });
    assert.equal((await fetch(base + "/web/applications?" + q)).status, 401);
    async function auth(email) {
      const login = await fetch(base + "/web/auth/login", {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(login.status, 200);
      return login.headers.get("set-cookie").split(";")[0];
    }
    const cookie = await auth("owner@apply.test"),
      otherCookie = await auth("other@apply.test");
    const list = () =>
      fetch(base + "/web/applications?" + q, {
        headers: { Origin: origin, Cookie: cookie },
      });
    const rows = await (await list()).json();
    assert.equal(rows.rows.length, 1);
    assert.equal(rows.rows[0].payload.firstName, "Amina");
    for (const [key, value] of Object.entries(input)) {
      if (
        [
          "operationId",
          "courseId",
          "website",
          "referralSources",
          "classTimeOther",
        ].includes(key)
      )
        continue;
      assert.deepEqual(rows.rows[0].payload[key], value, `Saved field: ${key}`);
    }
    // The removed class time details field is accepted from older forms but not stored.
    assert.equal(rows.rows[0].payload.classTimeOther, undefined);
    assert.deepEqual(
      rows.rows[0].payload.referralSources,
      [...input.referralSources].sort(),
    );
    assert.equal(rows.slug, slug);
    assert.equal(
      (
        await fetch(base + "/web/applications?" + q, {
          headers: { Origin: origin, Cookie: otherCookie },
        })
      ).status,
      403,
    );
    await pool.query(
      "UPDATE courses SET status='archived' WHERE school_id=$1",
      [a.schoolId],
    );
    assert.equal(
      (await publicApi({ ...input, operationId: randomUUID() })).status,
      409,
    );
    assert.equal((await publicApi(input)).status, 201); // A retry still returns its original receipt.
    await pool.query("UPDATE courses SET status='active' WHERE school_id=$1", [
      a.schoolId,
    ]);
    assert.equal(
      (await pool.query("SELECT count(*)::int AS n FROM course_enrollments"))
        .rows[0].n,
      0,
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM sync_records WHERE entity_type='student'",
        )
      ).rows[0].n,
      0,
    );
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.school_id',$1,true)", [b.schoolId]);
      await c.query("SET LOCAL ROLE scholar_tenant");
      assert.equal(
        (await c.query("SELECT * FROM student_applications")).rowCount,
        0,
      );
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
    // "Same as next of kin" stores the next of kin as the emergency contact, whatever else was sent.
    const stored = async (email) =>
      (
        await pool.query(
          "SELECT payload FROM student_applications WHERE school_id=$1 AND payload->>'email'=$2",
          [a.schoolId, email],
        )
      ).rows[0]?.payload;
    assert.equal(
      (
        await publicApi({
          ...input,
          operationId: randomUUID(),
          email: "same@example.test",
          emergencySameAsNextOfKin: true,
        })
      ).status,
      201,
    );
    // The start date decides the intake month and year, whatever month and year are sent.
    const nextYear = new Date().getUTCFullYear() + 1;
    assert.equal(
      (
        await publicApi({
          ...input,
          operationId: randomUUID(),
          email: "december@example.test",
          preferredStartDate: nextYear + "-12-31",
          intakeMonth: "February",
          intakeYear: String(nextYear + 1),
        })
      ).status,
      201,
    );
    const december = await stored("december@example.test");
    assert.deepEqual(
      [december.intakeMonth, december.intakeYear],
      ["December", String(nextYear)],
    );
    const same = await stored("same@example.test");
    assert.deepEqual(
      [
        same.emergencySameAsNextOfKin,
        same.emergencyFirstName,
        same.emergencyLastName,
        same.emergencyRelationship,
        same.emergencyPhone,
      ],
      [true, "Mary", "Wanjiru", input.nextOfKinRelationship, input.nextOfKinPhone],
    );
    assert.equal(
      (
        await publicApi({
          ...input,
          operationId: randomUUID(),
          email: "single@example.test",
          nextOfKinName: "Mary",
          emergencyFirstName: "",
          emergencyLastName: "",
          emergencyRelationship: "",
          emergencyPhone: "",
          emergencySameAsNextOfKin: true,
        })
      ).status,
      201,
    );
    const single = await stored("single@example.test");
    assert.deepEqual([single.emergencyFirstName, single.emergencyLastName], ["Mary", ""]);
    assert.equal(
      (
        await publicApi({
          ...input,
          operationId: randomUUID(),
          email: "flag@example.test",
          emergencySameAsNextOfKin: "yes",
        })
      ).status,
      400,
    );
    assert.equal((await stored(input.email)).emergencySameAsNextOfKin, false);
    await t.test(
      "public desktop, mobile, cross-site iframe submission and staff inbox",
      { skip: process.env.SCHOLAR_APPLICATIONS_E2E !== "1" },
      async () => {
        const child = spawn(
          process.execPath,
          [
            frontendVite("REACT"),
            "--host",
            "127.0.0.1",
            "--port",
            String(port),
          ],
          {
            cwd: frontendDir("REACT"),
            env: { ...process.env, VITE_API_URL: base },
            windowsHide: true,
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        let output = "";
        child.stdout.on("data", (x) => (output += x));
        child.stderr.on("data", (x) => (output += x));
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
          if (child.exitCode !== null || n === 99) throw Error(output);
          await new Promise((r) => setTimeout(r, 100));
        }
        const { chromium, expect } = await import("@playwright/test");
        const browser = await chromium.launch({
          channel: "msedge",
          headless: true,
        });
        cleanup.push(() => browser.close());
        const page = await browser.newPage({
          viewport: { width: 1440, height: 1000 },
        });
        await page.goto(origin + "/apply/" + slug);
        await expect(
          page.getByRole("heading", { name: "Apply to study with us" }),
        ).toBeVisible();
        await mkdir("dist/ui-review", { recursive: true });
        await page.screenshot({
          path: "dist/ui-review/applications-public.png",
          fullPage: true,
        });
        await page.setViewportSize({ width: 390, height: 844 });
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        await page.screenshot({
          path: "dist/ui-review/applications-mobile.png",
          fullPage: true,
        });
        // A real parent on another origin; third-party cookies are unnecessary.

        const { createServer: createHttpServer } = await import("node:http");
        const host = createHttpServer((req, res) => {
          res.setHeader("Content-Type", "text/html");
          res.end(
            `<iframe title="Apply" src="${origin}/apply/${slug}?embed=1" width="100%" height="1000"></iframe>`,
          );
        });
        await new Promise((r) => host.listen(0, "127.0.0.1", r));
        cleanup.push(async () => {
          host.closeAllConnections();
          await new Promise((r) => host.close(r));
        });
        await page.goto("http://localhost:" + host.address().port);
        const frame = page.frameLocator("iframe");
        await frame
          .getByLabel("Course you are applying for *")
          .selectOption(course);
        await frame.getByLabel("First name *", { exact: true }).fill("Brian");
        await frame.getByLabel("Last name *", { exact: true }).fill("Otieno");
        await frame
          .getByLabel("Email address *", { exact: true })
          .fill("brian@example.test");
        await frame
          .getByLabel("Phone number *", { exact: true })
          .fill("0722345678");
        for (const [label, key] of [
          ["Date of birth *", "birthDate"],
          ["Nationality / citizenship *", "nationality"],
          ["ID / passport number *", "nationalId"],
          ["Grade / score attained *", "grade"],
          ["Preferred start date *", "preferredStartDate"],
          ["Fee payer name *", "feePayerName"],
          ["Fee payer phone number *", "feePayerPhone"],
          ["Next of kin name *", "nextOfKinName"],
          ["Next of kin relationship *", "nextOfKinRelationship"],
          ["Next of kin phone number *", "nextOfKinPhone"],
        ])
          await frame.getByLabel(label, { exact: true }).fill(input[key]);
        // The intake year is locked and follows the start date (next year here).
        const intakeYear = frame.getByLabel("Preferred intake year *", {
          exact: true,
        });
        assert.equal(await intakeYear.inputValue(), input.intakeYear);
        assert.equal(await intakeYear.getAttribute("readonly"), "");
        const intakeMonth = frame.getByLabel("Preferred intake month *", {
          exact: true,
        });
        assert.equal(await intakeMonth.inputValue(), input.intakeMonth);
        assert.equal(await intakeMonth.getAttribute("readonly"), "");
        // Emergency contact defaults to the next of kin, with its fields hidden.
        await expect(
          frame.getByRole("checkbox", { name: "Same as next of kin" }),
        ).toBeChecked();
        assert.equal(
          await frame
            .getByLabel("Emergency contact first name *", { exact: true })
            .count(),
          0,
        );
        // Paying fees yourself reuses your own name, phone and email, locked.
        await frame
          .getByLabel("Who will pay your fees? *", { exact: true })
          .selectOption("Self");
        const payerName = frame.getByLabel("Fee payer name *", { exact: true });
        assert.equal(await payerName.inputValue(), "Brian Otieno");
        assert.equal(await payerName.getAttribute("readonly"), "");
        assert.equal(
          await frame
            .getByLabel("Fee payer email address", { exact: true })
            .inputValue(),
          "brian@example.test",
        );
        for (const [label, key] of [
          ["Gender *", "gender"],
          ["Highest academic qualification *", "qualification"],
          ["Preferred class time *", "classTime"],
          ["Mode of training *", "trainingMode"],
          ["Who will pay your fees? *", "feePayer"],
        ])
          await frame
            .getByLabel(label, { exact: true })
            .selectOption(input[key]);
        await frame
          .getByRole("checkbox", { name: "Instagram", exact: true })
          .check();
        await frame.getByRole("checkbox", { name: /I confirm/ }).check();
        await frame
          .getByRole("checkbox", { name: /may use these details/ })
          .check();
        await frame.getByRole("button", { name: "Submit application" }).click();
        await expect(
          frame.getByRole("heading", { name: "Application received" }),
        ).toBeVisible();
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.goto(origin);
        await page.getByLabel("Email address").fill("owner@apply.test");
        await page.getByLabel("Password", { exact: true }).fill(password);
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await page
          .getByRole("button", { name: "Applications", exact: true })
          .click();
        await expect(
          page.getByRole("cell", { name: "Brian Otieno" }).first(),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: "Message Brian Otieno" }),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Open", exact: true })
          .first()
          .click();
        await expect(
          page.getByRole("heading", { name: "Brian Otieno" }),
        ).toBeVisible();
        await page.screenshot({
          path: "dist/ui-review/applications-inbox.png",
          fullPage: true,
        });
      },
    );
    await pool.query("UPDATE schools SET status='suspended' WHERE id=$1", [
      a.schoolId,
    ]);
    assert.equal((await publicApi(input)).status, 423);
  },
);

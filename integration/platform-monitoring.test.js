import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { bootstrapPlatformOperator } from "../src/platform-bootstrap.js";
import { authorizePlatformFixture } from "./mfa-fixture.js";

test(
  "platform monitoring preserves scope, exact totals and bounded metadata",
  { timeout: 180000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar Monitoring Fixture Password!";
    const a = await service.provision({
      schoolName: "Alpha tertiary",
      email: "alpha@monitor.test",
      name: "Alpha owner",
      password,
    });
    const b = await service.provision({
      schoolName: "Beta college",
      email: "beta@monitor.test",
      name: "Beta owner",
      password,
    });
    const literal = await service.provision({
      schoolName: "Literal %_ institute",
      email: "literal@monitor.test",
      name: "Literal owner",
      password,
    });
    const op = await bootstrapPlatformOperator(pool, {
      email: "operator@monitor.test",
      name: "Monitor operator",
      password,
      reason: "Verified fixture operator",
    });
    const auth = await service.login({
      email: "operator@monitor.test",
      password,
    });
    await service.openBrowserSession(auth.accessToken, "platform");
    await authorizePlatformFixture(
      service,
      auth.accessToken,
      "operator@monitor.test",
    );
    const owner = await service.login({
      email: "alpha@monitor.test",
      password,
    });
    await service.openBrowserSession(owner.accessToken, "tenant");
    const origin = "http://127.0.0.1:5174",
      tenantOrigin = "http://127.0.0.1:5173";
    const server = createApp({
      service,
      webOnly: true,
      adminOrigin: origin,
      webOrigin: tenantOrigin,
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    const base = "http://127.0.0.1:" + server.address().port;
    const get = (
      path,
      token = auth.accessToken,
      app = "platform",
      requestOrigin = origin,
    ) =>
      fetch(base + path, {
        headers: {
          Origin: requestOrigin,
          Cookie:
            (app === "platform" ? "scholar_platform=" : "scholar_web=") + token,
        },
      });
    const ok = async (response) => {
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    const summary = () => get("/admin/monitoring/summary").then(ok);
    const tenants = (query) =>
      get("/admin/monitoring/tenants?" + new URLSearchParams(query)).then(ok);
    const detail = (schoolId, section = "audit", after = null) =>
      get(
        "/admin/monitoring/tenant?" +
          new URLSearchParams({
            schoolId,
            section,
            ...(after ? { after } : {}),
          }),
      ).then(ok);
    const command = (action, subjectId, input) =>
      service.platformCommand(auth.accessToken, {
        operationId: randomUUID(),
        subjectId,
        action,
        input,
      });
    const planId = randomUUID(),
      invoiceA = randomUUID(),
      invoiceB = randomUUID(),
      paymentA = randomUUID(),
      paymentB = randomUUID();
    const startsAt = new Date(Date.now() - 86400000).toISOString(),
      endsAt = new Date(Date.now() + 3 * 86400000).toISOString();
    await command("plan.create", planId, {
      name: "Monitoring monthly",
      priceMinor: 125000,
      currency: "KES",
      intervalMonths: 1,
      active: true,
      version: 0,
      reason: "Fixture plan",
    });
    const invoiceInput = {
      planId,
      startsAt,
      endsAt,
      graceDays: 2,
      subscriptionVersion: 0,
      reason: "Fixture coverage",
    };
    await command("invoice.issue", invoiceA, {
      ...invoiceInput,
      schoolId: a.schoolId,
    });
    await command("invoice.issue", invoiceB, {
      ...invoiceInput,
      schoolId: b.schoolId,
    });
    const paymentInput = {
      amountMinor: 50000,
      method: "bank",
      receivedAt: new Date(Date.now() - 60000).toISOString(),
      reason: "Verified fixture payment",
    };
    await command("payment.record", paymentA, {
      ...paymentInput,
      invoiceId: invoiceA,
      reference: "ALPHA",
    });
    await command("payment.record", paymentB, {
      ...paymentInput,
      invoiceId: invoiceB,
      reference: "BETA",
    });
    await command("payment.reverse", paymentB, {
      reason: "Correct beta entry",
    });
    const voidId = randomUUID();
    await command("invoice.issue", voidId, {
      ...invoiceInput,
      schoolId: b.schoolId,
    });
    await command("invoice.void", voidId, { reason: "Void unused coverage" });
    await command("subscription.assign", a.schoolId, {
      planId,
      status: "active",
      startsAt,
      endsAt,
      graceDays: 2,
      version: 0,
      reason: "Approved alpha coverage",
    });
    await command("institution.suspend", b.schoolId, {
      version: 1,
      reason: "Beta institution review",
    });
    const onboarding = await command("onboarding.create", randomUUID(), {
      schoolName: "Pending college",
      ownerEmail: "pending@monitor.test",
      verified: true,
      reason: "Verified request",
    });
    await t.test(
      "platform audiences, origins and current operator grants guard every monitoring route",
      async () => {
        for (const path of [
          "/admin/monitoring/summary",
          "/admin/monitoring/tenants",
          "/admin/monitoring/tenant?schoolId=" + a.schoolId,
        ]) {
          assert.equal(
            (await get(path, owner.accessToken, "platform")).status,
            401,
          );
          assert.equal(
            (await get(path, auth.accessToken, "platform", tenantOrigin))
              .status,
            403,
          );
        }
        assert.equal(
          (
            await get(
              "/web/monitoring/summary",
              owner.accessToken,
              "tenant",
              tenantOrigin,
            )
          ).status,
          404,
        );
        const text = JSON.stringify(await summary());
        assert.ok(!text.includes(onboarding.activationToken));
        assert.doesNotMatch(
          text,
          /password_hash|token_hash|csrfToken|activationToken|licenceKey/,
        );
      },
    );
    await t.test(
      "summary totals reconcile reversals and voids without crossing currencies",
      async () => {
        const s = await summary();
        assert.equal(s.lifecycle.find((r) => r.status === "active").count, "2");
        assert.equal(
          s.lifecycle.find((r) => r.status === "suspended").count,
          "1",
        );
        assert.equal(
          s.subscriptions.find((r) => r.status === "active").count,
          "1",
        );
        assert.equal(
          s.subscriptions.find((r) => r.status === "unassigned").count,
          "2",
        );
        assert.equal(s.attention.expiring_seven_days, "1");
        assert.equal(
          s.onboarding.find((r) => r.status === "pending").count,
          "1",
        );
        assert.deepEqual(s.money, [
          {
            currency: "KES",
            invoiced_minor: "250000",
            recorded_minor: "100000",
            reversed_minor: "50000",
            net_recorded_minor: "50000",
            outstanding_minor: "200000",
          },
        ]);
        assert.ok(s.recent.length <= 20);
        assert.ok(Date.parse(s.asOf));
        const d = await detail(a.schoolId);
        assert.deepEqual(d.money, [
          {
            currency: "KES",
            invoiced_minor: "125000",
            recorded_minor: "50000",
            reversed_minor: "0",
            net_recorded_minor: "50000",
            outstanding_minor: "75000",
          },
        ]);
        assert.equal(d.owners[0].email, "alpha@monitor.test");
        assert.equal(d.subscription.plan_name, "Monitoring monthly");
      },
    );
    await t.test(
      "search is literal, filters compose and unknown IDs or invalid cursors are rejected",
      async () => {
        assert.deepEqual(
          (await tenants({ search: "%_" })).rows.map((r) => r.id),
          [literal.schoolId],
        );
        assert.deepEqual(
          (
            await tenants({
              search: "ALPHA",
              status: "active",
              subscription: "active",
            })
          ).rows.map((r) => r.id),
          [a.schoolId],
        );
        assert.equal(
          (await tenants({ search: "alpha", status: "suspended" })).total,
          "0",
        );
        assert.equal(
          (await tenants({ search: b.schoolId })).rows[0].status,
          "suspended",
        );
        assert.equal(
          (await get("/admin/monitoring/tenants?status=bogus")).status,
          400,
        );
        assert.equal(
          (await get("/admin/monitoring/tenants?after=bogus")).status,
          400,
        );
        assert.equal(
          (await get("/admin/monitoring/tenants?search=" + "x".repeat(201)))
            .status,
          400,
        );
        assert.equal(
          (await get("/admin/monitoring/tenant?schoolId=" + randomUUID()))
            .status,
          404,
        );
        assert.equal(
          (
            await get(
              "/admin/monitoring/tenant?schoolId=" +
                a.schoolId +
                "&section=audit&after=9223372036854775808",
            )
          ).status,
          400,
        );
        assert.equal(
          (
            await get(
              "/admin/monitoring/tenant?schoolId=" +
                a.schoolId +
                "&section=students",
            )
          ).status,
          400,
        );
      },
    );
    await t.test(
      "tenant history includes related decisions but excludes other institutions and private payloads",
      async () => {
        const alpha = await detail(a.schoolId),
          beta = await detail(b.schoolId);
        assert.ok(alpha.rows.some((r) => r.subject_id === invoiceA));
        assert.ok(alpha.rows.some((r) => r.subject_id === paymentA));
        assert.ok(
          !alpha.rows.some(
            (r) => r.subject_id === invoiceB || r.subject_id === paymentB,
          ),
        );
        assert.ok(
          beta.rows.some(
            (r) => r.event === "payment.reverse" && r.subject_id === paymentB,
          ),
        );
        assert.equal((await detail(a.schoolId, "invoices")).rows.length, 1);
        assert.equal(
          (await detail(a.schoolId, "payments")).rows[0].reference,
          "ALPHA",
        );
        assert.doesNotMatch(
          JSON.stringify(alpha),
          /password_hash|token_hash|activationToken|licenceKey|student|guardian|staff/i,
        );
        assert.equal(
          (
            await get(
              "/admin/monitoring/tenant?schoolId=" + onboarding.schoolId,
            )
          ).status,
          404,
        );
        await service.activateOwner({
          activationToken: onboarding.activationToken,
          name: "Pending owner",
          password,
        });
        const handoffs = await detail(onboarding.schoolId, "onboardings");
        assert.equal(handoffs.rows[0].status, "activated");
        assert.equal(handoffs.tenant.subscription_status, "required");
        assert.ok(
          !JSON.stringify(handoffs).includes(onboarding.activationToken),
        );
        const events = (await detail(onboarding.schoolId)).rows;
        assert.ok(events.some((r) => r.event === "onboarding.create"));
        assert.ok(events.some((r) => r.event === "owner.activated"));
        const licenceInvoice = randomUUID();
        await command("invoice.issue", licenceInvoice, {
          ...invoiceInput,
          schoolId: literal.schoolId,
        });
        await command("payment.record", randomUUID(), {
          ...paymentInput,
          amountMinor: 125000,
          invoiceId: licenceInvoice,
          reference: "LITERAL",
        });
        const key = await command("licence.issue", randomUUID(), {
          invoiceId: licenceInvoice,
          reason: "Private owner key",
        });
        const licences = await detail(literal.schoolId, "licences");
        assert.equal(licences.rows[0].id, key.id);
        assert.ok(!JSON.stringify(licences).includes(key.licenceKey));
        assert.ok(
          (await detail(literal.schoolId)).rows.some(
            (r) => r.subject_id === key.id,
          ),
        );
      },
    );
    await t.test(
      "coverage filters distinguish scheduled, trial, grace, expired and cancelled periods",
      async () => {
        const cases = [
          ["scheduled", "active", 2, 4, 0],
          ["trial", "trial", -1, 2, 0],
          ["grace", "active", -4, -1, 2],
          ["expired", "active", -4, -2, 1],
          ["cancelled", "cancelled", -1, 2, 30],
        ];
        for (const [expected, status, start, end, grace] of cases) {
          const id = randomUUID();
          await pool.query(
            "INSERT INTO schools(id,name,subscription_required) VALUES($1,$2,true)",
            [id, "Coverage fixture " + expected],
          );
          await pool.query(
            `INSERT INTO platform_subscriptions(school_id,plan_id,plan_version,plan_name,price_minor,currency,interval_months,status,starts_at,ends_at,grace_days)
            VALUES($1,$2,1,'Coverage fixture',125000,'KES',1,$3,now()+$4*interval '1 day',now()+$5*interval '1 day',$6)`,
            [id, planId, status, start, end, grace],
          );
          const filtered = await tenants({
            search: "Coverage fixture " + expected,
            subscription: expected,
          });
          assert.equal(filtered.total, "1");
          assert.equal(filtered.rows[0].id, id);
          assert.equal((await detail(id)).tenant.subscription_status, expected);
          const catalog = await service.platformCatalog(auth.accessToken, {
            section: "subscriptions",
          });
          assert.equal(catalog.rows.find((r) => r.id === id).status, expected);
        }
      },
    );
    await t.test(
      "directory and recent-first activity pagination are bounded and do not repeat records",
      async () => {
        await pool.query(
          "INSERT INTO schools(id,name) SELECT gen_random_uuid(),'Paged institution '||n FROM generate_series(1,105) n",
        );
        const first = await tenants({ search: "Paged institution" });
        assert.equal(first.total, "105");
        assert.equal(first.rows.length, 100);
        assert.ok(first.next);
        const second = await tenants({
          search: "Paged institution",
          after: first.next,
        });
        assert.equal(second.rows.length, 5);
        assert.equal(second.next, null);
        assert.equal(
          new Set([...first.rows, ...second.rows].map((r) => r.id)).size,
          105,
        );
        await pool.query(
          "INSERT INTO platform_audit(actor_id,event,subject_id,reason) SELECT $1,'fixture.monitoring',$2,'Bounded fixture event '||n FROM generate_series(1,105) n",
          [op.userId, a.schoolId],
        );
        const page = await detail(a.schoolId);
        assert.equal(page.rows.length, 100);
        assert.ok(page.next);
        for (let i = 1; i < page.rows.length; i++)
          assert.ok(
            BigInt(page.rows[i - 1].sequence) > BigInt(page.rows[i].sequence),
          );
        const next = await detail(a.schoolId, "audit", page.next);
        assert.equal(
          new Set([...page.rows, ...next.rows].map((r) => r.sequence)).size,
          page.rows.length + next.rows.length,
        );
      },
    );
    await t.test(
      "large currency totals stay exact beyond JavaScript safe integers",
      async () => {
        await pool.query(
          `INSERT INTO platform_invoices(id,school_id,plan_id,plan_version,plan_name,amount_minor,currency,interval_months,starts_at,ends_at,grace_days,subscription_version,actor_id,reason)
      SELECT gen_random_uuid(),$1,$2,1,'Large total fixture',999999999999,'USD',1,now(),now()+interval '1 month',0,0,$3,'Exact aggregate fixture' FROM generate_series(1,10000)`,
          [
            literal.schoolId,
            planId,
            (
              await pool.query(
                "SELECT id FROM users WHERE email='operator@monitor.test'",
              )
            ).rows[0].id,
          ],
        );
        const s = await summary(),
          usd = s.money.find((r) => r.currency === "USD");
        assert.equal(usd.invoiced_minor, "9999999999990000");
        assert.equal(usd.outstanding_minor, "9999999999990000");
        assert.equal(usd.net_recorded_minor, "0");
        assert.equal(s.money.length, 2);
        const d = await detail(literal.schoolId, "invoices");
        assert.equal(d.rows.length, 100);
        assert.ok(d.next);
      },
    );
    await t.test(
      "revoked platform grants invalidate monitoring without granting tenant access",
      async () => {
        await pool.query(
          "UPDATE platform_operators SET active=false WHERE user_id=(SELECT id FROM users WHERE email=$1)",
          ["operator@monitor.test"],
        );
        assert.equal((await get("/admin/monitoring/summary")).status, 403);
        assert.equal((await get("/admin/monitoring/tenants")).status, 403);
        assert.equal(
          (await get("/admin/monitoring/tenant?schoolId=" + a.schoolId)).status,
          403,
        );
      },
    );
  },
);

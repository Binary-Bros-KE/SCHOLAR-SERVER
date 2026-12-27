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
  "platform invoices, manual payments and single-use licences",
  { timeout: 180000 },
  async (t) => {
    const { pool, cleanup } = await postgresFixture(t);
    await migrate(pool);
    const service = createService(pool),
      password = "Scholar Billing Fixture Password!";
    const a = await service.provision({
      schoolName: "Billing Institution A",
      email: "billing-a@fixture.test",
      name: "Owner A",
      password,
    });
    const b = await service.provision({
      schoolName: "Billing Institution B",
      email: "billing-b@fixture.test",
      name: "Owner B",
      password,
    });
    await bootstrapPlatformOperator(pool, {
      email: "billing-operator@fixture.test",
      name: "Billing Operator",
      password,
      reason: "Fixture authority verified",
    });
    const origin = "http://127.0.0.1:5173",
      adminOrigin = "http://127.0.0.1:5174";
    const server = createApp({
      service,
      webOnly: true,
      webOrigin: origin,
      adminOrigin,
      authLimit: 200,
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    const base = "http://127.0.0.1:" + server.address().port;
    async function login(email, platform = false) {
      const prefix = platform ? "/admin" : "/web";
      const response = await fetch(base + prefix + "/auth/login", {
        method: "POST",
        headers: {
          Origin: platform ? adminOrigin : origin,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email, password }),
      });
      assert.equal(response.status, 200, await response.clone().text());
      const cookie = response.headers.get("set-cookie").split(";")[0];
      if (platform)
        await authorizePlatformFixture(service, cookie.split("=")[1], email);
      const session = await (
        await fetch(base + prefix + "/session", {
          headers: { Cookie: cookie, Origin: platform ? adminOrigin : origin },
        })
      ).json();
      return { cookie, csrf: session.csrfToken, platform };
    }
    const operator = await login("billing-operator@fixture.test", true),
      owner = await login("billing-a@fixture.test"),
      other = await login("billing-b@fixture.test");
    const api = (auth, path, body) =>
      fetch(base + path, {
        method: body ? "POST" : "GET",
        headers: {
          Cookie: auth.cookie,
          Origin: auth.platform ? adminOrigin : origin,
          "Content-Type": "application/json",
          "X-Scholar-CSRF": auth.csrf,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    // Retired invoice-token compatibility is exercised internally, never through the removed client route.
    async function historicalRedeem(auth, input) {
      try {
        return Response.json(
          await service.redeemLicence(auth.cookie.split("=")[1], input),
        );
      } catch (e) {
        return Response.json({ error: e.code }, { status: e.status ?? 500 });
      }
    }
    const command = (
      action,
      subjectId,
      input,
      operationId = randomUUID(),
      auth = operator,
    ) =>
      api(auth, "/admin/platform/commands", {
        operationId,
        subjectId,
        action,
        input,
      });
    const ok = async (r) => {
      assert.equal(r.status, 200, await r.clone().text());
      return r.json();
    };
    const catalog = (section) =>
      okResponse(api(operator, "/admin/platform?section=" + section));
    async function okResponse(p) {
      return ok(await p);
    }
    const planId = randomUUID(),
      invoiceId = randomUUID(),
      paymentId = randomUUID();
    const startsAt = new Date(Date.now() - 86400000).toISOString(),
      endsAt = new Date(Date.now() + 30 * 86400000).toISOString();
    const invoiceInput = {
      schoolId: a.schoolId,
      planId,
      startsAt,
      endsAt,
      graceDays: 2,
      subscriptionVersion: 0,
      reason: "Agreed monthly licence coverage",
    };
    const paymentInput = {
      invoiceId,
      amountMinor: 100000,
      method: "bank",
      reference: "BANK-0001",
      receivedAt: new Date(Date.now() - 60000).toISOString(),
      reason: "Verified statement entry",
    };
    let licence;
    await t.test(
      "immutable invoice snapshots, exact partial payments, duplicate references and overpayment prevention",
      async () => {
        await ok(
          await command("plan.create", planId, {
            name: "Monthly billing fixture",
            priceMinor: 125000,
            currency: "KES",
            intervalMonths: 1,
            active: true,
            version: 0,
            reason: "Create fixture plan",
          }),
        );
        assert.equal(
          (
            await command(
              "invoice.issue",
              invoiceId,
              invoiceInput,
              randomUUID(),
              owner,
            )
          ).status,
          403,
        );
        await ok(await command("invoice.issue", invoiceId, invoiceInput));
        await ok(
          await command("plan.update", planId, {
            name: "Changed plan",
            priceMinor: 250000,
            currency: "KES",
            intervalMonths: 1,
            active: true,
            version: 1,
            reason: "Updated future price",
          }),
        );
        assert.equal(
          (await catalog("invoices")).rows[0].amount_minor,
          "125000",
        );
        assert.equal(
          (
            await command("licence.issue", randomUUID(), {
              invoiceId,
              reason: "Not yet paid",
            })
          ).status,
          409,
        );
        const operationId = randomUUID();
        await ok(
          await command("payment.record", paymentId, paymentInput, operationId),
        );
        assert.equal(
          (
            await ok(
              await command(
                "payment.record",
                paymentId,
                paymentInput,
                operationId,
              ),
            )
          ).replayed,
          true,
        );
        assert.equal(
          (
            await command(
              "payment.record",
              paymentId,
              { ...paymentInput, amountMinor: 1 },
              operationId,
            )
          ).status,
          409,
        );
        assert.equal(
          (
            await command("payment.record", randomUUID(), {
              ...paymentInput,
              amountMinor: 1,
              reference: " bank-0001 ",
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await command("payment.record", randomUUID(), {
              ...paymentInput,
              amountMinor: 25001,
              reference: "OVER",
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await command("payment.record", randomUUID(), {
              ...paymentInput,
              amountMinor: 1.25,
              reference: "FRACTION",
            })
          ).status,
          400,
        );
        const partial = (await catalog("invoices")).rows[0];
        assert.equal(partial.paid_minor, "100000");
        assert.equal(
          (
            await command("invoice.void", invoiceId, {
              reason: "Cannot hide paid invoice",
            })
          ).status,
          409,
        );
        await ok(
          await command("payment.record", randomUUID(), {
            ...paymentInput,
            amountMinor: 25000,
            reference: "BANK-0002",
          }),
        );
        assert.equal((await catalog("invoices")).rows[0].paid_minor, "125000");
        for (const table of ["platform_invoices", "platform_payments"]) {
          await assert.rejects(
            pool.query("DELETE FROM " + table),
            /append|immutable|audit/i,
          );
          await assert.rejects(
            pool.query("TRUNCATE " + table + " CASCADE"),
            /append|immutable|audit/i,
          );
        }
      },
    );
    await t.test(
      "historical invoice tokens remain private, single-use and institution-bound for restore compatibility",
      async () => {
        const keyId = randomUUID(),
          operationId = randomUUID(),
          input = { invoiceId, reason: "Deliver privately" };
        const first = await ok(
          await command("licence.issue", keyId, input, operationId),
        );
        assert.ok(first.licenceKey);
        assert.equal(
          (await ok(await command("licence.issue", keyId, input, operationId)))
            .licenceKey,
          undefined,
        );
        const receipts = await pool.query(
          "SELECT response FROM platform_commands",
        );
        assert.ok(!JSON.stringify(receipts.rows).includes(first.licenceKey));
        assert.doesNotMatch(
          JSON.stringify(await catalog("licences")),
          /token_hash|licenceKey/,
        );
        const redeem = (auth, key, schoolId = a.schoolId, op = randomUUID()) =>
          historicalRedeem(auth, {
            schoolId,
            licenceKey: key,
            operationId: op,
          });
        assert.equal(
          (await redeem(other, first.licenceKey, b.schoolId)).status,
          409,
        );
        assert.equal((await redeem(other, first.licenceKey)).status, 403);
        // A viewer of institution A (an account of A, as every account belongs to one institution).
        const viewerId = randomUUID();
        await pool.query(
          "INSERT INTO users(id,email,name,password_hash,school_id) VALUES($1,'billing-viewer@fixture.test','Viewer',(SELECT password_hash FROM users WHERE id=$2),$3)",
          [viewerId, b.ownerId, a.schoolId],
        );
        await pool.query(
          "INSERT INTO memberships(school_id,user_id,role,legacy_access) VALUES($1,$2,'viewer',false)",
          [a.schoolId, viewerId],
        );
        const viewer = await login("billing-viewer@fixture.test");
        assert.equal((await redeem(viewer, first.licenceKey)).status, 403);
        const issued = await ok(
          await command("licence.issue", randomUUID(), {
            invoiceId,
            reason: "Replace private delivery",
          }),
        );
        assert.equal((await redeem(owner, first.licenceKey)).status, 409);
        await ok(
          await command("payment.reverse", paymentId, {
            reason: "Incorrect statement entry",
          }),
        );
        assert.equal((await redeem(owner, issued.licenceKey)).status, 409);
        assert.equal((await catalog("invoices")).rows[0].paid_minor, "25000");
        assert.equal(
          (
            await command("payment.reverse", paymentId, {
              reason: "Duplicate reversal",
            })
          ).status,
          409,
        );
        assert.equal(
          (await command("payment.record", randomUUID(), paymentInput)).status,
          409,
        );
        await ok(
          await command("payment.record", randomUUID(), {
            ...paymentInput,
            reference: "CORRECTED-BANK-0001",
          }),
        );
        licence = await ok(
          await command("licence.issue", randomUUID(), {
            invoiceId,
            reason: "Confirmed corrected payment",
          }),
        );
        await pool.query(
          "UPDATE schools SET subscription_required=true WHERE id=$1",
          [a.schoolId],
        );
        assert.equal(
          (
            await api(
              owner,
              "/web/workspace?schoolId=" +
                a.schoolId +
                "&workspace=admin&legacy=true",
            )
          ).status,
          423,
        );
        await pool.query(
          "CREATE FUNCTION reject_licence_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'licence fixture audit failure'; END $$; CREATE TRIGGER reject_licence_audit BEFORE INSERT ON platform_audit FOR EACH ROW EXECUTE FUNCTION reject_licence_audit()",
        );
        try {
          assert.equal((await redeem(owner, licence.licenceKey)).status, 500);
        } finally {
          await pool.query(
            "DROP TRIGGER reject_licence_audit ON platform_audit; DROP FUNCTION reject_licence_audit()",
          );
        }
        assert.equal(
          (
            await pool.query(
              "SELECT redeemed_at FROM platform_licences WHERE id=$1",
              [licence.id],
            )
          ).rows[0].redeemed_at,
          null,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT 1 FROM platform_subscriptions WHERE school_id=$1",
              [a.schoolId],
            )
          ).rowCount,
          0,
        );
        const operations = [randomUUID(), randomUUID()];
        const responses = await Promise.all(
          operations.map((op) =>
            redeem(owner, licence.licenceKey, a.schoolId, op),
          ),
        );
        assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
        const winningOperation =
          operations[responses.findIndex((r) => r.status === 200)];
        assert.equal(
          (
            await ok(
              await redeem(
                owner,
                licence.licenceKey,
                a.schoolId,
                winningOperation,
              ),
            )
          ).replayed,
          true,
        );
        assert.equal((await redeem(owner, licence.licenceKey)).status, 409);
        assert.equal(
          (
            await api(
              owner,
              "/web/workspace?schoolId=" +
                a.schoolId +
                "&workspace=admin&legacy=true",
            )
          ).status,
          200,
        );
        const coverage = (
          await pool.query(
            "SELECT * FROM platform_subscriptions WHERE school_id=$1",
            [a.schoolId],
          )
        ).rows[0];
        assert.equal(coverage.price_minor, "125000");
        assert.equal(coverage.plan_name, "Monthly billing fixture");
        assert.equal(
          (
            await command("invoice.void", invoiceId, {
              reason: "Cannot void redeemed coverage",
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await command("licence.revoke", licence.id, {
              reason: "Cannot revoke consumed key",
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await api(
              other,
              "/web/workspace?schoolId=" +
                b.schoolId +
                "&workspace=admin&legacy=true",
            )
          ).status,
          200,
        );
      },
    );
    await t.test(
      "audit failures roll back financial changes and receipts; parallel payments cannot overpay",
      async () => {
        const id = randomUUID();
        await ok(
          await command("invoice.issue", id, {
            ...invoiceInput,
            subscriptionVersion: 1,
          }),
        );
        const p = randomUUID(),
          op = randomUUID(),
          input = {
            ...paymentInput,
            invoiceId: id,
            amountMinor: 150000,
            reference: "ROLLBACK",
          };
        await pool.query(
          "CREATE FUNCTION reject_billing_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'billing fixture audit failure'; END $$; CREATE TRIGGER reject_billing_audit BEFORE INSERT ON platform_audit FOR EACH ROW EXECUTE FUNCTION reject_billing_audit()",
        );
        try {
          assert.equal(
            (await command("payment.record", p, input, op)).status,
            500,
          );
        } finally {
          await pool.query(
            "DROP TRIGGER reject_billing_audit ON platform_audit; DROP FUNCTION reject_billing_audit()",
          );
        }
        assert.equal(
          (await pool.query("SELECT 1 FROM platform_payments WHERE id=$1", [p]))
            .rowCount,
          0,
        );
        assert.equal(
          (
            await pool.query(
              "SELECT 1 FROM platform_commands WHERE operation_id=$1",
              [op],
            )
          ).rowCount,
          0,
        );
        const results = await Promise.all([
          command("payment.record", p, input, op),
          command("payment.record", randomUUID(), {
            ...input,
            reference: "CONCURRENT",
          }),
        ]);
        assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
      },
    );
    await t.test(
      "voids, expiry, stale coverage and suspension prevent licence activation",
      async () => {
        const id = randomUUID();
        await ok(
          await command("invoice.issue", id, {
            ...invoiceInput,
            subscriptionVersion: 1,
          }),
        );
        await ok(
          await command("invoice.void", id, {
            reason: "Coverage agreement cancelled",
          }),
        );
        assert.equal(
          (
            await command("payment.record", randomUUID(), {
              ...paymentInput,
              invoiceId: id,
              reference: "VOIDED",
            })
          ).status,
          409,
        );
        const renew = async () =>
          ok(
            await command("subscription.renew", a.schoolId, {
              planId,
              status: "active",
              startsAt,
              endsAt,
              graceDays: 0,
              version: 1,
              reason: "Explicit operator renewal",
            }),
          );
        const otherInvoice = randomUUID();
        await ok(
          await command("invoice.issue", otherInvoice, {
            ...invoiceInput,
            subscriptionVersion: 1,
          }),
        );
        await ok(
          await command("payment.record", randomUUID(), {
            ...paymentInput,
            invoiceId: otherInvoice,
            amountMinor: 250000,
            reference: "STALE-KEY",
          }),
        );
        const key = await ok(
          await command("licence.issue", randomUUID(), {
            invoiceId: otherInvoice,
            reason: "Fixture key",
          }),
        );
        const redeem = () =>
          historicalRedeem(owner, {
            schoolId: a.schoolId,
            licenceKey: key.licenceKey,
            operationId: randomUUID(),
          });
        await pool.query(
          "UPDATE platform_licences SET expires_at=now()-interval '1 second' WHERE id=$1",
          [key.id],
        );
        assert.equal((await redeem()).status, 409);
        await pool.query(
          "UPDATE platform_licences SET expires_at=now()+interval '1 day' WHERE id=$1",
          [key.id],
        );
        await pool.query("UPDATE schools SET status='suspended' WHERE id=$1", [
          a.schoolId,
        ]);
        assert.equal((await redeem()).status, 423);
        await pool.query("UPDATE schools SET status='active' WHERE id=$1", [
          a.schoolId,
        ]);
        await renew();
        assert.equal((await redeem()).status, 409);
        assert.equal(
          (
            await command("licence.issue", randomUUID(), {
              invoiceId: otherInvoice,
              reason: "Cannot silently replace changed coverage",
            })
          ).status,
          409,
        );
        const rows = (await catalog("payments")).rows;
        assert.ok(rows.some((r) => r.reversed_at));
        assert.ok(rows.every((r) => r.currency === "KES"));
        assert.equal(
          (await api(owner, "/web/platform?section=payments")).status,
          404,
        );
        const noCsrf = await fetch(base + "/web/subscription/redeem", {
          method: "POST",
          headers: {
            Cookie: owner.cookie,
            Origin: origin,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        });
        assert.equal(noCsrf.status, 403);
      },
    );
    await t.test(
      "complete billing and licence history survives database recovery",
      { skip: process.env.SCHOLAR_RECOVERY_E2E !== "1" },
      async (t) => {
        const { verifyRecovery } = await import("./recovery-fixture.js");
        await verifyRecovery(t, pool, {
          email: "billing-a@fixture.test",
          password,
        });
      },
    );
  },
);

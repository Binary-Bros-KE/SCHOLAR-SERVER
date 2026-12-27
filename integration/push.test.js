import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import webpush from "web-push";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { createPushSender, pushEndpoint } from "../src/push.js";

test("push endpoints are limited to real browser push services", () => {
  assert.ok(pushEndpoint("https://fcm.googleapis.com/fcm/send/abc"));
  assert.ok(pushEndpoint("https://updates.push.services.mozilla.com/wpush/v2/abc"));
  assert.ok(pushEndpoint("https://web.push.apple.com/abc"));
  for (const bad of [
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://127.0.0.1/push",
    "https://evil.example/fcm.googleapis.com",
    "https://googleapis.com.evil.example/x",
    "https://fcm.googleapis.com:8443/x",
    "not a url",
  ])
    assert.equal(pushEndpoint(bad), null, bad);
});

test("web push: device sign-up, delivery of new notifications, dead devices and sign-out", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const keys = { ...webpush.generateVAPIDKeys(), subject: "mailto:test@push.test" };
  const service = createService(pool, { push: keys }),
    password = "School Desk push fixture password!";
  const a = await service.provision({ schoolName: "Push School", email: "owner@push.test", name: "Owner", password });
  const slug = (await pool.query("SELECT slug FROM schools WHERE id=$1", [a.schoolId])).rows[0].slug;
  const owner = (await pool.query("SELECT user_id FROM memberships WHERE school_id=$1 AND role='owner'", [a.schoolId])).rows[0].user_id;
  const course = randomUUID();
  await pool.query("INSERT INTO courses(school_id,id,payload,created_by) VALUES($1,$2,$3,$4)", [
    a.schoolId,
    course,
    { name: "Professional Barista Course", duration: "5 weeks" },
    owner,
  ]);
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
  const login = await fetch(base + "/web/auth/login", {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "owner@push.test", password }),
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const csrf = (await (await fetch(base + "/web/session", { headers: { Cookie: cookie } })).json()).csrfToken;
  const q = new URLSearchParams({ schoolId: a.schoolId, workspace: "admin", legacy: "true" });
  const api = (path, body) =>
    fetch(base + path + "?" + q, {
      method: body ? "POST" : "GET",
      headers: { Origin: origin, Cookie: cookie, "Content-Type": "application/json", "X-Scholar-CSRF": csrf },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  assert.equal((await (await api("/web/push/key")).json()).publicKey, keys.publicKey);
  const device = {
    endpoint: "https://fcm.googleapis.com/fcm/send/device-one",
    keys: { p256dh: "BOrUqyZ0f2c0yEwjxhG8x3Gm1O5vDkqAxR7nLsq7P7wXb0M2x6wqV9tQd3fZ1q2Hn8kQyR4cZc8sY1tD3eB5a2c", auth: "ZXhhbXBsZWF1dGgxMjM0" },
  };
  assert.equal((await api("/web/push/commands", { action: "subscribe", subscription: { ...device, endpoint: "https://127.0.0.1/steal" } })).status, 400);
  assert.equal((await api("/web/push/commands", { action: "subscribe", subscription: { ...device, keys: { p256dh: "x y", auth: "a" } } })).status, 400);
  assert.equal((await api("/web/push/commands", { action: "subscribe", subscription: device })).status, 200);
  assert.equal((await api("/web/push/commands", { action: "subscribe", subscription: device })).status, 200, "re-subscribing is idempotent");
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM push_subscriptions WHERE school_id=$1", [a.schoolId])).rows[0].n, 1);

  // A public application notifies the owner; the sender pushes it to their device once.
  const sent = [];
  let reply = () => ({});
  const sender = createPushSender(pool, {
    keys,
    logger: { warn() {}, error() {} },
    send: async (subscription, payload, options) => {
      sent.push({ subscription, payload: JSON.parse(payload), options });
      const r = reply();
      if (r.statusCode) throw Object.assign(new Error("push"), r);
    },
  });
  const apply = await fetch(base + "/web/public/applications?" + new URLSearchParams({ slug }), {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body: JSON.stringify({
      operationId: randomUUID(), courseId: course, firstName: "Amina", lastName: "Wanjiru", email: "amina@example.test",
      phone: "0712345678", birthDate: "2001-04-12", gender: "Female", nationality: "Kenyan", nationalId: "A1234567",
      religion: "Christian", address: "Nairobi, Kenya", qualification: "Secondary education / KCSE", grade: "B+",
      previousInstitution: "Example High School", completionYear: "2019", qualificationOther: "", intakeMonth: "January",
      intakeYear: String(new Date().getUTCFullYear() + 1), preferredStartDate: new Date().getUTCFullYear() + 1 + "-01-15",
      classTime: "Evening", classTimeOther: "After 5pm", trainingMode: "Physical classes", referralSources: ["Instagram"],
      referralOther: "", feePayer: "Parent / guardian", feePayerName: "Mary Wanjiru", feePayerPhone: "0722000111",
      feePayerEmail: "mary@example.test", feePayerOther: "", nextOfKinName: "Mary Wanjiru", nextOfKinRelationship: "Mother",
      nextOfKinPhone: "0722000111", nextOfKinEmail: "mary@example.test", emergencyFirstName: "Joseph", emergencyLastName: "Wanjiru",
      emergencyRelationship: "Father", emergencyPhone: "0733000111", message: "", consent: true, rulesAccepted: true,
      mediaConsent: false, website: "",
    }),
  });
  assert.equal(apply.status, 201);
  const bell = await (await api("/web/notifications")).json();
  assert.equal(bell.rows[0].kind, "application.received");
  assert.equal(bell.rows[0].title, "New application: Amina Wanjiru");
  assert.equal(await sender.deliverDue(), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subscription.endpoint, device.endpoint);
  assert.equal(sent[0].payload.title, "New application: Amina Wanjiru");
  assert.equal(sent[0].payload.page, "Applications");
  assert.deepEqual(sent[0].options.vapidDetails, keys);
  assert.equal(await sender.deliverDue(), 0, "each notification is pushed once");

  // A device the push service no longer knows (410) is forgotten.
  reply = () => ({ statusCode: 410 });
  await pool.query(
    "INSERT INTO notifications(school_id,id,user_id,kind,title) VALUES($1,$2,$3,'test','Hello')",
    [a.schoolId, randomUUID(), owner],
  );
  await sender.deliverDue();
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM push_subscriptions WHERE school_id=$1", [a.schoolId])).rows[0].n, 0);

  // Signing out of push on a device removes only that device.
  reply = () => ({});
  await api("/web/push/commands", { action: "subscribe", subscription: device });
  const out = await (await api("/web/push/commands", { action: "unsubscribe", endpoint: device.endpoint })).json();
  assert.deepEqual(out, { subscribed: false, removed: 1 });

  // A server without keys still records notifications but pushes nothing.
  const quiet = createPushSender(pool, { keys: null, send: async () => assert.fail("must not send") });
  await pool.query("INSERT INTO notifications(school_id,id,user_id,kind,title) VALUES($1,$2,$3,'test','Quiet')", [a.schoolId, randomUUID(), owner]);
  assert.equal(await quiet.deliverDue(), 1);
  service.applicationMailer.stop();
});

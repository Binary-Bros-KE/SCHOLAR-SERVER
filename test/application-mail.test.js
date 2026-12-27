import test from "node:test";
import assert from "node:assert/strict";
import { mailTarget, applicationEmail } from "../src/application-mail.js";
import { requiredDeposit, admissionSettingsInput } from "../src/domain/admission-settings.js";

test("production mail servers must be public addresses on mail ports", async () => {
  for (const host of ["127.0.0.1", "10.0.0.5", "192.168.1.10", "172.16.0.1", "169.254.169.254", "::1", "localhost"])
    await assert.rejects(mailTarget(host, 587, true), { code: "MAIL_HOST_NOT_ALLOWED" }, host);
  await assert.rejects(mailTarget("8.8.8.8", 5432, true), { code: "MAIL_PORT_NOT_ALLOWED" });
  assert.equal(await mailTarget("8.8.8.8", 465, true), "8.8.8.8");
  // Development allows local mail catchers.
  assert.equal(await mailTarget("127.0.0.1", 1025, false), "127.0.0.1");
});

test("deposits never exceed the course fee", () => {
  assert.equal(requiredDeposit(3500000, { type: "percent", value: 5000 }), 1750000);
  assert.equal(requiredDeposit(3500000, { type: "percent", value: 0 }), 0);
  assert.equal(requiredDeposit(3500000, { type: "fixed", value: 500000 }), 500000);
  assert.equal(requiredDeposit(300000, { type: "fixed", value: 500000 }), 300000);
  assert.equal(requiredDeposit(undefined, { type: "percent", value: 5000 }), 0);
});

test("settings validation and email wording", () => {
  const mail = { host: "smtp.gmail.com", port: 465, security: "tls", username: "a@b.co", fromName: "", fromEmail: "a@b.co" };
  const ok = admissionSettingsInput({ deposit: { type: "fixed", value: 100 }, paymentInstructions: "", mail });
  assert.equal(ok.password, undefined);
  assert.throws(() => admissionSettingsInput({ deposit: { type: "fixed", value: 100 }, paymentInstructions: "", mail: { ...mail, host: "bad host" } }), { code: "ADMISSION_SETTINGS_INVALID_MAIL_HOST" });
  const none = applicationEmail("acknowledged", { school: "S", firstName: "A", course: "C", reference: "R", depositMinor: 0, deposit: { type: "percent", value: 0 } });
  assert.match(none.body, /contact you about the next steps/);
});

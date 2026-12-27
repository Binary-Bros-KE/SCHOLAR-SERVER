import * as v from "../validation.js";
import { fail } from "../errors.js";
const invalid = (field) => fail(400, "ADMISSION_SETTINGS_INVALID_" + field);
const text = (value, max, field) => {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.trim().length > max) invalid(field);
  return value.trim();
};
export const MAIL_SECURITY = ["tls", "starttls", "none"];
export const DEFAULT_ADMISSION_SETTINGS = {
  deposit: { type: "percent", value: 0 },
  paymentInstructions: "",
  mail: { host: "", port: 587, security: "starttls", username: "", fromName: "", fromEmail: "" },
};
// Percent deposits are in hundredths of a percent (5000 = 50%); fixed ones in minor units.
export function admissionSettingsInput(input) {
  v.fields(input, ["deposit", "paymentInstructions", "mail"]);
  v.fields(input.deposit, ["type", "value"]);
  const { type, value } = input.deposit;
  if (type !== "percent" && type !== "fixed") invalid("DEPOSIT");
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    (type === "percent" && value > 10000) ||
    (type === "fixed" && value > 100_000_000_00)
  )
    invalid("DEPOSIT");
  // The password is optional: leaving it out keeps the saved one.
  v.fields(input.mail, ["host", "port", "security", "username", "password", "fromName", "fromEmail"], [
    "host",
    "port",
    "security",
    "username",
    "fromName",
    "fromEmail",
  ]);
  const m = input.mail;
  const host = text(m.host, 253, "MAIL_HOST").toLowerCase();
  if (host && !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(host))
    invalid("MAIL_HOST");
  if (!Number.isSafeInteger(m.port) || m.port < 1 || m.port > 65535) invalid("MAIL_PORT");
  if (!MAIL_SECURITY.includes(m.security)) invalid("MAIL_SECURITY");
  const fromEmail = text(m.fromEmail, 254, "MAIL_FROM").toLowerCase();
  if (fromEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromEmail)) invalid("MAIL_FROM");
  if (host && !fromEmail) invalid("MAIL_FROM");
  let password;
  if (m.password !== undefined) {
    if (typeof m.password !== "string" || m.password.length > 500) invalid("MAIL_PASSWORD");
    password = m.password;
  }
  return {
    settings: {
      deposit: { type, value },
      paymentInstructions: text(input.paymentInstructions, 1000, "PAYMENT_INSTRUCTIONS"),
      mail: {
        host,
        port: m.port,
        security: m.security,
        username: text(m.username, 254, "MAIL_USERNAME"),
        fromName: text(m.fromName, 120, "MAIL_FROM"),
        fromEmail,
      },
    },
    password,
  };
}
// The least an applicant must pay to be admitted to a course; never more than the fee.
export function requiredDeposit(feeMinor, deposit) {
  const fee = Math.max(0, Number(feeMinor) || 0);
  return deposit.type === "fixed"
    ? Math.min(deposit.value, fee)
    : Math.round((fee * deposit.value) / 10000);
}

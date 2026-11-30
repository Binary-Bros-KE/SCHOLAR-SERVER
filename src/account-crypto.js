import {
  randomBytes,
  createCipheriv,
  createDecipheriv,
  createHmac,
  timingSafeEqual,
} from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
export function loadAccountKey(path, { production = false } = {}) {
  if (!existsSync(path)) {
    if (production) throw new Error("ACCOUNT_SECURITY_KEY_REQUIRED");
    mkdirSync(dirname(path), { recursive: true });
    try {
      writeFileSync(path, randomBytes(32), { flag: "wx", mode: 0o600 });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
  }
  const key = readFileSync(path);
  if (key.length !== 32) throw new Error("INVALID_ACCOUNT_SECURITY_KEY");
  return key;
}
export async function loadDatabaseAccountKey(
  pool,
  path,
  { production = false } = {},
) {
  const row = (
    await pool.query(
      "SELECT secret_encrypted AS value,'mfa:'||user_id::text AS purpose FROM platform_mfa UNION ALL SELECT payload_encrypted,'outbox:'||id::text FROM account_outbox LIMIT 1",
    )
  ).rows[0];
  // Never silently replace a lost key when encrypted records already exist.
  const key = loadAccountKey(path, { production: production || !!row });
  if (row) unseal(key, row.purpose, row.value);
  return key;
}
export function seal(key, purpose, value) {
  const iv = randomBytes(12),
    c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(purpose));
  const ciphertext = Buffer.concat([
    c.update(JSON.stringify(value), "utf8"),
    c.final(),
  ]);
  return [iv, c.getAuthTag(), ciphertext]
    .map((b) => b.toString("base64url"))
    .join(".");
}
export function unseal(key, purpose, value) {
  const [iv, tag, data] = value
    .split(".")
    .map((s) => Buffer.from(s, "base64url"));
  const c = createDecipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(purpose));
  c.setAuthTag(tag);
  return JSON.parse(
    Buffer.concat([c.update(data), c.final()]).toString("utf8"),
  );
}
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function base32(buffer) {
  let bits = 0,
    value = 0,
    out = "";
  for (const b of buffer) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}
function decode(value) {
  let bits = 0,
    n = 0,
    bytes = [];
  for (const c of value) {
    const i = alphabet.indexOf(c);
    if (i < 0) throw new Error("INVALID_BASE32");
    n = (n << 5) | i;
    bits += 5;
    if (bits >= 8) {
      bytes.push((n >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}
export function totp(
  secret,
  step = Math.floor(Date.now() / 30000),
  digits = 6,
) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", decode(secret)).update(counter).digest(),
    offset = digest[digest.length - 1] & 15;
  return String(
    (digest.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits,
  ).padStart(digits, "0");
}
export function matchTotp(secret, code, lastStep = -1, now = Date.now()) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code)) return null;
  const step = Math.floor(now / 30000);
  for (const candidate of [step, step - 1, step + 1])
    if (
      candidate > Number(lastStep) &&
      candidate >= 0 &&
      timingSafeEqual(Buffer.from(totp(secret, candidate)), Buffer.from(code))
    )
      return candidate;
  return null;
}

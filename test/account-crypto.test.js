import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  base32,
  totp,
  matchTotp,
  seal,
  unseal,
} from "../src/account-crypto.js";
test("TOTP matches RFC 6238 SHA1 vectors and rejects reused steps", () => {
  const secret = base32(Buffer.from("12345678901234567890"));
  for (const [time, code] of [
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])
    assert.equal(totp(secret, Math.floor(time / 30), 8), code);
  const code = totp(secret, 100);
  assert.equal(matchTotp(secret, code, 99, 3000000), 100);
  assert.equal(matchTotp(secret, code, 100, 3000000), null);
  assert.equal(matchTotp(secret, "123", -1, 3000000), null);
});
test("account encryption authenticates ciphertext and its account/message purpose", () => {
  const key = randomBytes(32),
    value = seal(key, "mfa:user-a", "private key");
  assert.equal(unseal(key, "mfa:user-a", value), "private key");
  assert.throws(() => unseal(key, "mfa:user-b", value));
  assert.throws(() => unseal(randomBytes(32), "mfa:user-a", value));
  const parts = value.split(".");
  parts[1] = Buffer.alloc(16).toString("base64url");
  assert.throws(() => unseal(key, "mfa:user-a", parts.join(".")));
});

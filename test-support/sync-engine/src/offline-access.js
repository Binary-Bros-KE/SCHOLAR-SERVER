import {
  createPublicKey,
  createHash,
  verify,
  randomBytes,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { OFFLINE_GRANT_MS, canWrite } from "../../../src/domain/index.js";

const derive = promisify(scrypt);
const options = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
function deny(code) {
  throw new Error(code);
}

export function verifyOfflineGrant(credentials, now = Date.now()) {
  const grant = credentials?.offlineGrant;
  if (
    !grant ||
    typeof grant.token !== "string" ||
    grant.token.length > 8192 ||
    typeof grant.publicKey !== "string" ||
    grant.publicKey.length > 2048
  )
    deny("OFFLINE_GRANT_REQUIRED");
  const parts = grant.token.split(".");
  const key = createPublicKey(grant.publicKey);
  if (
    parts.length !== 2 ||
    !/^[A-Za-z0-9_-]+$/.test(parts[0]) ||
    !/^[A-Za-z0-9_-]{86}$/.test(parts[1]) ||
    key.asymmetricKeyType !== "ed25519" ||
    createHash("sha256").update(grant.publicKey).digest("hex") !==
      grant.keyId ||
    !verify(
      null,
      Buffer.from(parts[0]),
      key,
      Buffer.from(parts[1], "base64url"),
    )
  )
    deny("INVALID_OFFLINE_SIGNATURE");
  const payload = JSON.parse(
    Buffer.from(parts[0], "base64url").toString("utf8"),
  );
  if (
    payload.audience !==
      (credentials.workspace ? "scholar-workspace-v1" : "scholar-offline-v1") ||
    payload.userId !== credentials.userId ||
    payload.schoolId !== credentials.schoolId ||
    payload.deviceId !== credentials.deviceId ||
    !["owner", "admin", "staff", "viewer"].includes(payload.role) ||
    !Number.isSafeInteger(payload.issuedAt) ||
    !Number.isSafeInteger(payload.expiresAt) ||
    payload.expiresAt - payload.issuedAt !== OFFLINE_GRANT_MS
  )
    deny("OFFLINE_GRANT_SCOPE_MISMATCH");
  if (now + 300_000 < Math.max(payload.issuedAt, credentials.lastSeenAt ?? 0))
    deny("CLOCK_ROLLBACK_RECONNECT_REQUIRED");
  if (now >= payload.expiresAt) deny("OFFLINE_ACCESS_EXPIRED");
  if (
    credentials.workspace &&
    (payload.workspace !== credentials.workspace ||
      payload.profileId !== credentials.deviceId ||
      payload.policyVersion !== 1 ||
      payload.revision !== credentials.revision ||
      !Array.isArray(payload.actions) ||
      !Array.isArray(payload.scopes))
  )
    deny("OFFLINE_GRANT_SCOPE_MISMATCH");
  if (credentials.knownDenied) deny("ACCESS_REVOKED_RECONNECT_REQUIRED");
  return payload;
}

export function createOfflineAccess({ read, update, now = Date.now }) {
  let unlocked = false;
  let busy = false;
  let generation = 0;
  function touch() {
    const current = read();
    if (current)
      update({
        ...current,
        lastSeenAt: Math.max(current.lastSeenAt ?? 0, now()),
      });
  }
  return {
    status() {
      try {
        const grant = verifyOfflineGrant(read(), now());
        return {
          unlocked,
          pinConfigured: !!read().offlinePin,
          role: grant.role,
          expiresAt: new Date(grant.expiresAt).toISOString(),
          lockedUntil: read().pinLockedUntil ?? null,
          reason: null,
        };
      } catch (error) {
        unlocked = false;
        return {
          unlocked: false,
          pinConfigured: !!read()?.offlinePin,
          role: null,
          expiresAt: null,
          lockedUntil: read()?.pinLockedUntil ?? null,
          reason: error.message,
        };
      }
    },
    openOnline() {
      verifyOfflineGrant(read(), now());
      generation++;
      unlocked = true;
      touch();
    },
    lock() {
      generation++;
      unlocked = false;
      touch();
    },
    authorize(type = "read") {
      const grant = verifyOfflineGrant(read(), now());
      if (!unlocked) deny("LOCAL_ACCESS_LOCKED");
      if (type !== "read" && !canWrite(grant.role, type))
        deny("LOCAL_ROLE_FORBIDDEN");
      touch();
      return grant;
    },
    async setPin(pin) {
      if (!unlocked) deny("LOCAL_ACCESS_LOCKED");
      if (typeof pin !== "string" || !/^\d{6,12}$/.test(pin))
        deny("PIN_REQUIRES_6_TO_12_DIGITS");
      if (busy) deny("UNLOCK_BUSY");
      busy = true;
      const epoch = generation;
      try {
        verifyOfflineGrant(read(), now());
        const salt = randomBytes(16).toString("hex");
        const key = await derive(pin, salt, 64, options);
        if (!unlocked || generation !== epoch) deny("LOCAL_ACCESS_LOCKED");
        verifyOfflineGrant(read(), now());
        update({
          ...read(),
          offlinePin: { salt, hash: key.toString("hex") },
          pinFailures: 0,
          pinLockedUntil: null,
          lastSeenAt: Math.max(read().lastSeenAt ?? 0, now()),
        });
      } finally {
        busy = false;
      }
    },
    async unlock(pin) {
      if (busy) deny("UNLOCK_BUSY");
      busy = true;
      const epoch = generation;
      try {
        const current = read();
        verifyOfflineGrant(current, now());
        if (!current.offlinePin) deny("OFFLINE_PIN_NOT_CONFIGURED");
        if (current.pinLockedUntil && now() < current.pinLockedUntil)
          deny("OFFLINE_PIN_TEMPORARILY_LOCKED");
        if (typeof pin !== "string" || !/^\d{6,12}$/.test(pin))
          deny("INVALID_PIN");
        const key = await derive(pin, current.offlinePin.salt, 64, options);
        if (generation !== epoch) deny("LOCAL_ACCESS_LOCKED");
        verifyOfflineGrant(read(), now());
        if (
          !timingSafeEqual(key, Buffer.from(current.offlinePin.hash, "hex"))
        ) {
          const failures = (read().pinFailures ?? 0) + 1;
          update({
            ...read(),
            pinFailures: failures >= 5 ? 0 : failures,
            pinLockedUntil: failures >= 5 ? now() + 300_000 : null,
            lastSeenAt: Math.max(read().lastSeenAt ?? 0, now()),
          });
          deny("INVALID_PIN");
        }
        update({
          ...read(),
          pinFailures: 0,
          pinLockedUntil: null,
          lastSeenAt: Math.max(read().lastSeenAt ?? 0, now()),
        });
        unlocked = true;
        return this.status();
      } finally {
        busy = false;
      }
    },
  };
}

import {
  generateKeyPairSync,
  createPrivateKey,
  createPublicKey,
  createHash,
  sign,
  randomUUID,
} from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { OFFLINE_GRANT_MS } from "./domain/index.js";

export function createOfflineSigner(
  privateKey = generateKeyPairSync("ed25519").privateKey,
) {
  if (privateKey.asymmetricKeyType !== "ed25519")
    throw new Error("Offline signing key must use Ed25519");
  const publicKey = createPublicKey(privateKey)
    .export({ type: "spki", format: "pem" })
    .toString();
  const keyId = createHash("sha256").update(publicKey).digest("hex");
  return {
    publicKey,
    keyId,
    issue(
      { userId, schoolId, deviceId, role, ...workspace },
      now = Date.now(),
    ) {
      const payload = {
        audience: workspace.workspace
          ? "scholar-workspace-v1"
          : "scholar-offline-v1",
        grantId: randomUUID(),
        userId,
        schoolId,
        deviceId,
        role,
        ...workspace,
        issuedAt: now,
        expiresAt: now + OFFLINE_GRANT_MS,
      };
      const encoded = Buffer.from(JSON.stringify(payload)).toString(
        "base64url",
      );
      return {
        token: `${encoded}.${sign(null, Buffer.from(encoded), privateKey).toString("base64url")}`,
        publicKey,
        keyId,
      };
    },
  };
}

/** Persist the server key so issued grants remain verifiable across server restarts. */
export function loadOfflineSigner(filename) {
  mkdirSync(dirname(filename), { recursive: true });
  try {
    const key = generateKeyPairSync("ed25519").privateKey.export({
      type: "pkcs8",
      format: "pem",
    });
    writeFileSync(filename, key, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  return createOfflineSigner(createPrivateKey(readFileSync(filename)));
}

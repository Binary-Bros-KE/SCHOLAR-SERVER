import { loadOfflineSigner } from "./offline-signer.js";
if (!process.env.OFFLINE_SIGNING_KEY_FILE)
  throw new Error("OFFLINE_SIGNING_KEY_FILE_REQUIRED");
const signer = loadOfflineSigner(process.env.OFFLINE_SIGNING_KEY_FILE);
console.log(JSON.stringify({ keyId: signer.keyId, status: "ready" }));

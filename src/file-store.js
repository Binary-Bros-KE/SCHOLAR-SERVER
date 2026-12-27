import { createHash, createHmac } from "node:crypto";
import { readSecret } from "./config.js";

// Where uploaded files (student documents) live. With SCHOLAR_FILES_BUCKET set they go to a
// private S3-compatible bucket (Cloudflare R2, Backblaze B2, MinIO); the database keeps only the
// key. Without it, files stay in the database, which suits development and tests.
//
//   SCHOLAR_FILES_ENDPOINT    https://<account>.r2.cloudflarestorage.com  (R2)
//                             https://s3.<region>.backblazeb2.com          (B2)
//   SCHOLAR_FILES_REGION      auto (R2) or the B2 region, e.g. eu-central-003
//   SCHOLAR_FILES_BUCKET      the private bucket's name
//   SCHOLAR_FILES_ACCESS_KEY_ID / SCHOLAR_FILES_SECRET_ACCESS_KEY  (or *_FILE for either)
//
// Requests are signed with AWS Signature V4, so no SDK is needed.
export function fileStoreConfig(env = process.env) {
  const bucket = env.SCHOLAR_FILES_BUCKET;
  if (!bucket) return null;
  const endpoint = env.SCHOLAR_FILES_ENDPOINT,
    accessKeyId = readSecret("SCHOLAR_FILES_ACCESS_KEY_ID", env),
    secretAccessKey = readSecret("SCHOLAR_FILES_SECRET_ACCESS_KEY", env);
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error("INVALID_SCHOLAR_FILES_ENDPOINT");
  }
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error("INVALID_SCHOLAR_FILES_BUCKET");
  if (!accessKeyId || !secretAccessKey) throw new Error("SCHOLAR_FILES_KEYS_REQUIRED");
  if (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname)) throw new Error("SCHOLAR_FILES_HTTPS_REQUIRED");
  return { endpoint: url.origin, region: env.SCHOLAR_FILES_REGION || "auto", bucket, accessKeyId, secretAccessKey };
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
// Each path segment of the object key, percent-encoded as S3 expects.
const encodeKey = (key) => key.split("/").map((p) => encodeURIComponent(p).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())).join("/");

// Signs one request (AWS Signature V4, header form) and returns the headers to send.
export function signedHeaders(c, method, url, headers, payloadHash, now = new Date()) {
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ""),
    day = amzDate.slice(0, 8);
  const all = { ...headers, host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const names = Object.keys(lower).sort();
  const canonical = [method, url.pathname, url.search.slice(1), names.map((h) => `${h}:${lower[h]}\n`).join(""), names.join(";"), payloadHash].join("\n");
  const scope = `${day}/${c.region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  const signingKey = hmac(hmac(hmac(hmac("AWS4" + c.secretAccessKey, day), c.region), "s3"), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(toSign).digest("hex");
  const { host, ...sent } = lower;
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

export function createS3Store(c, { fetchImpl = fetch } = {}) {
  async function send(method, key, body = Buffer.alloc(0), headers = {}) {
    const url = new URL(`${c.endpoint}/${c.bucket}/${encodeKey(key)}`);
    return fetchImpl(url, {
      method,
      headers: signedHeaders(c, method, url, headers, sha256(body)),
      ...(method === "PUT" ? { body } : {}),
      signal: AbortSignal.timeout(30000),
    });
  }
  const failed = async (r, action) => {
    const detail = (await r.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
    const error = new Error(`File storage ${action} failed (${r.status}) ${detail}`);
    error.code = "FILE_STORAGE_UNAVAILABLE";
    return error;
  };
  return {
    kind: "s3",
    async put(key, data, contentType) {
      const r = await send("PUT", key, data, { "content-type": contentType, "content-length": data.length });
      if (!r.ok) throw await failed(r, "upload");
    },
    async get(key) {
      const r = await send("GET", key);
      if (!r.ok) throw await failed(r, "download");
      return Buffer.from(await r.arrayBuffer());
    },
    async remove(key) {
      const r = await send("DELETE", key);
      if (!r.ok && r.status !== 404) throw await failed(r, "delete");
    },
  };
}

// The store this server uses, or null to keep files in the database.
export function fileStore(env = process.env) {
  const c = fileStoreConfig(env);
  return c ? createS3Store(c) : null;
}

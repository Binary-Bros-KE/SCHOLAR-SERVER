import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createS3Store, fileStoreConfig, signedHeaders } from "../src/file-store.js";

// AWS's published Signature V4 example for S3 (GET Object with a Range header).
test("requests are signed exactly as AWS's published example", () => {
  const c = { region: "us-east-1", accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
  const h = signedHeaders(
    c,
    "GET",
    new URL("https://examplebucket.s3.amazonaws.com/test.txt"),
    { range: "bytes=0-9" },
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    new Date("2013-05-24T00:00:00Z"),
  );
  assert.equal(
    h.authorization,
    "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
  );
});

test("settings: off without a bucket, and refuse plain http to remote hosts or missing keys", () => {
  assert.equal(fileStoreConfig({}), null);
  const base = { SCHOLAR_FILES_BUCKET: "scholar-files", SCHOLAR_FILES_ENDPOINT: "https://acct.r2.cloudflarestorage.com", SCHOLAR_FILES_ACCESS_KEY_ID: "k", SCHOLAR_FILES_SECRET_ACCESS_KEY: "s" };
  assert.equal(fileStoreConfig(base).region, "auto");
  assert.throws(() => fileStoreConfig({ ...base, SCHOLAR_FILES_ENDPOINT: "http://example.com" }), /HTTPS_REQUIRED/);
  assert.throws(() => fileStoreConfig({ ...base, SCHOLAR_FILES_SECRET_ACCESS_KEY: "" }), /KEYS_REQUIRED/);
});

test("put, get and delete go to the bucket path with a signature", async (t) => {
  const objects = new Map(),
    seen = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (x) => chunks.push(x));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization });
      if (req.method === "PUT") objects.set(req.url, Buffer.concat(chunks));
      if (req.method === "GET" && !objects.has(req.url)) return res.writeHead(404).end("NoSuchKey");
      if (req.method === "DELETE") objects.delete(req.url);
      res.writeHead(req.method === "DELETE" ? 204 : 200).end(req.method === "GET" ? objects.get(req.url) : undefined);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(r)));
  const store = createS3Store({ endpoint: `http://127.0.0.1:${server.address().port}`, region: "auto", bucket: "files", accessKeyId: "k", secretAccessKey: "s" });
  const data = Buffer.from("%PDF-1.4 test");
  await store.put("schools/a/student-documents/b", data, "application/pdf");
  assert.deepEqual(await store.get("schools/a/student-documents/b"), data);
  await store.remove("schools/a/student-documents/b");
  await assert.rejects(store.get("schools/a/student-documents/b"), /FILE_STORAGE_UNAVAILABLE|404/);
  assert.equal(seen[0].url, "/files/schools/a/student-documents/b");
  assert.match(seen[0].auth, /^AWS4-HMAC-SHA256 Credential=k\/\d{8}\/auto\/s3\/aws4_request/);
});

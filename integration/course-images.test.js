import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { createServer as httpServer } from "node:http";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { createS3Store } from "../src/file-store.js";

const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.from("course cover one")]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("course cover two")]);
const upload = (type, data) => ({ contentType: type, data: data.toString("base64") });

test("course cover photos: upload, replace, remove, public versioned reads, bucket storage and tenant boundaries", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  // A stand-in S3 bucket that keeps objects in memory.
  const objects = new Map();
  const s3 = httpServer((req, res) => {
    const chunks = [];
    req.on("data", (x) => chunks.push(x));
    req.on("end", () => {
      if (req.method === "PUT") objects.set(req.url, Buffer.concat(chunks));
      if (req.method === "DELETE") objects.delete(req.url);
      if (req.method === "GET" && !objects.has(req.url)) return res.writeHead(404).end();
      res.writeHead(200).end(req.method === "GET" ? objects.get(req.url) : undefined);
    });
  });
  await new Promise((r) => s3.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => s3.close(r)));
  const files = createS3Store({ endpoint: "http://127.0.0.1:" + s3.address().port, region: "auto", bucket: "scholar", accessKeyId: "k", secretAccessKey: "s" });
  const password = "School Desk course image fixture password!";
  const inDatabase = createService(pool),
    inBucket = createService(pool, { files });
  const a = await inDatabase.provision({ schoolName: "Covers A", email: "a@covers.test", name: "Owner A", password });
  const b = await inDatabase.provision({ schoolName: "Covers B", email: "b@covers.test", name: "Owner B", password });
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + socket.address().port;
  await new Promise((r) => socket.close(r));
  const bases = [];
  for (const service of [inDatabase, inBucket]) {
    const server = createApp({ service, webOnly: true, webOrigin: origin, authLimit: 100 });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    cleanup.push(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    });
    bases.push("http://127.0.0.1:" + server.address().port);
  }
  const [dbBase, bucketBase] = bases;
  async function login(email) {
    const r = await fetch(dbBase + "/web/auth/login", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(r.status, 200, email);
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const session = await (await fetch(dbBase + "/web/session", { headers: { Cookie: cookie } })).json();
    return { cookie, csrf: session.csrfToken };
  }
  const owner = await login("a@covers.test"),
    other = await login("b@covers.test");
  const api = (path, body, { auth = owner, school = a.schoolId, base = dbBase } = {}) =>
    fetch(base + path + "?" + new URLSearchParams({ schoolId: school, legacy: "true", workspace: "admin" }), {
      method: body ? "POST" : "GET",
      headers: { Origin: origin, Cookie: auth.cookie, "Content-Type": "application/json", "X-Scholar-CSRF": auth.csrf },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  async function ok(r) {
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  }
  async function refused(r, status, error) {
    assert.equal(r.status, status, await r.clone().text());
    if (error) assert.equal((await r.json()).error, error);
  }
  const cover = (courseId, image, opts) => api("/web/courses/image", { operationId: randomUUID(), courseId, image }, opts);
  const publicImage = (courseId, v, school = a.schoolId, base = dbBase) =>
    fetch(base + "/web/public/course-image?" + new URLSearchParams({ school, course: courseId, ...(v ? { v: String(v) } : {}) }));
  const newCourse = async (name) => {
    const id = randomUUID();
    await ok(
      await api("/web/courses/commands", {
        operationId: randomUUID(),
        action: "course.create",
        subjectId: id,
        version: 0,
        input: { name, description: "", duration: "5 weeks", feeMinor: 0, color: "blue", exams: [{ id: randomUUID(), name: "Final", weight: 100 }] },
      }),
    );
    return id;
  };

  const barista = await newCourse("Professional Barista Course");
  assert.equal((await ok(await api("/web/courses"))).courses[0].image, null);

  // Upload: the course list and detail carry the cover's version; the public URL serves it.
  const first = { operationId: randomUUID(), courseId: barista, image: upload("image/png", PNG) };
  assert.deepEqual(await ok(await api("/web/courses/image", first)), { courseId: barista, image: 1 });
  assert.equal((await ok(await api("/web/courses/image", first))).replayed, true, "a retried upload is applied once");
  await refused(await api("/web/courses/image", { ...first, image: upload("image/jpeg", JPEG) }), 409, "OPERATION_REUSED");
  assert.equal((await ok(await api("/web/courses"))).courses[0].image, 1);
  assert.equal((await ok(await api("/web/courses/detail/" + barista))).course.image, 1);
  let r = await publicImage(barista, 1);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "image/png");
  assert.equal(r.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG);
  assert.equal((await publicImage(barista)).headers.get("cache-control"), "no-cache");

  // Only real images of the declared type, up to 2.5 MB.
  await refused(await cover(barista, upload("image/jpeg", PNG)), 400, "INVALID_COURSE_IMAGE");
  await refused(await cover(barista, upload("image/gif", PNG)), 400, "INVALID_COURSE_IMAGE");
  await refused(await cover(barista, upload("image/png", Buffer.concat([PNG, Buffer.alloc(2621440)]))), 413, "COURSE_IMAGE_TOO_LARGE");

  // Editing the course keeps its cover.
  const detail = (await ok(await api("/web/courses/detail/" + barista))).course;
  const edited = await ok(
    await api("/web/courses/commands", {
      operationId: randomUUID(),
      action: "course.update",
      subjectId: barista,
      version: detail.version,
      input: { name: detail.name, description: "Espresso and milk.", duration: detail.duration, feeMinor: 0, color: "teal", exams: detail.exams },
    }),
  );
  assert.equal(edited.course.image, 1);

  // Another school can neither change nor read this school's cover.
  await refused(await cover(barista, upload("image/png", PNG), { auth: other, school: b.schoolId }), 404);
  assert.equal((await publicImage(barista, 1, b.schoolId)).status, 404);

  // Removing keeps counting versions, so a later upload never reuses a cached address.
  assert.deepEqual(await ok(await cover(barista, null)), { courseId: barista, image: null });
  assert.equal((await ok(await api("/web/courses"))).courses[0].image, null);
  assert.equal((await publicImage(barista, 1)).status, 404);
  assert.equal((await ok(await cover(barista, upload("image/jpeg", JPEG)))).image, 3);

  // With a bucket the database keeps only the key, and a replaced cover's object is deleted.
  const latte = await newCourse("Latte Art Course");
  assert.equal((await ok(await cover(latte, upload("image/png", PNG), { base: bucketBase }))).image, 1);
  let row = (await pool.query("SELECT data,storage_key FROM course_images WHERE school_id=$1 AND course_id=$2", [a.schoolId, latte])).rows[0];
  assert.equal(row.data, null);
  assert.equal(row.storage_key, `schools/${a.schoolId}/course-images/${latte}/1`);
  assert.deepEqual([...objects.keys()], [`/scholar/${row.storage_key}`]);
  r = await publicImage(latte, 1, a.schoolId, bucketBase);
  assert.equal(r.status, 200);
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG);
  assert.equal((await ok(await cover(latte, upload("image/jpeg", JPEG), { base: bucketBase }))).image, 2);
  assert.deepEqual([...objects.keys()], [`/scholar/schools/${a.schoolId}/course-images/${latte}/2`]);
  assert.deepEqual(Buffer.from(await (await publicImage(latte, 2, a.schoolId, bucketBase)).arrayBuffer()), JPEG);
  // A server without the bucket cannot serve a bucket-stored cover.
  assert.equal((await publicImage(latte, 2)).status, 503);

  // Archived courses are read-only, their cover included.
  const archived = (await ok(await api("/web/courses/detail/" + latte))).course;
  await ok(await api("/web/courses/commands", { operationId: randomUUID(), action: "course.archive", subjectId: latte, version: archived.version, input: null }));
  await refused(await cover(latte, null, { base: bucketBase }), 409, "COURSE_ARCHIVED");
  const audit = (await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE school_id=$1 AND event='course.image-updated'", [a.schoolId])).rows[0];
  assert.equal(audit.n, 5);
  for (const s of [inDatabase, inBucket]) s.applicationMailer?.stop();
});

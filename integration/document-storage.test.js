import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";
import { admissionDay } from "../src/domain/admissions.js";
import { createServer as httpServer } from "node:http";
import { createS3Store } from "../src/file-store.js";

// A minimal SMTP server that records each message it accepts.
function fakeSmtp() {
  const messages = [];
  const server = createServer((socket) => {
    let data = false,
      buffer = "",
      message = { raw: "" };
    socket.write("220 fake ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      for (let i; (i = buffer.indexOf("\r\n")) >= 0; ) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (data) {
          if (line === ".") {
            data = false;
            // Undo quoted-printable soft line breaks so the text can be searched.
            messages.push({ ...message, text: message.raw.replace(/=\n/g, "") });
            message = { raw: "" };
            socket.write("250 OK\r\n");
          } else message.raw += line + "\n";
          continue;
        }
        const command = line.slice(0, 4).toUpperCase();
        if (command === "EHLO" || command === "HELO") socket.write("250 fake\r\n");
        else if (command === "RCPT") {
          message.to = line;
          socket.write("250 OK\r\n");
        } else if (command === "DATA") {
          data = true;
          socket.write("354 go ahead\r\n");
        } else if (command === "QUIT") {
          socket.write("221 bye\r\n");
          socket.end();
        } else socket.write("250 OK\r\n");
      }
    });
  });
  return { server, messages };
}


test("documents in a bucket: the database keeps only the key", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  // A stand-in S3 bucket that keeps objects in memory.
  const objects = new Map();
  let down = false;
  const s3 = httpServer((req, res) => {
    const chunks = [];
    req.on("data", (x) => chunks.push(x));
    req.on("end", () => {
      if (down) return res.writeHead(503).end("down");
      if (req.method === "PUT") objects.set(req.url, Buffer.concat(chunks));
      if (req.method === "DELETE") objects.delete(req.url);
      if (req.method === "GET" && !objects.has(req.url)) return res.writeHead(404).end();
      res.writeHead(200).end(req.method === "GET" ? objects.get(req.url) : undefined);
    });
  });
  await new Promise((r) => s3.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => s3.close(r)));
  const files = createS3Store({ endpoint: "http://127.0.0.1:" + s3.address().port, region: "auto", bucket: "scholar", accessKeyId: "k", secretAccessKey: "s" });
  const service = createService(pool, { files }),
    password = "Scholar classroom fixture password!";
  const a = await service.provision({ schoolName: "Bucket A", email: "a@bucket.test", name: "Owner A", password });
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const origin = "http://127.0.0.1:" + socket.address().port;
  await new Promise((r) => socket.close(r));
  const server = createApp({ service, webOnly: true, webOrigin: origin, authLimit: 100 });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  const base = "http://127.0.0.1:" + server.address().port;
  async function login(email, pass = password) {
    const r = await fetch(base + "/web/auth/login", {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: pass }),
    });
    assert.equal(r.status, 200, email);
    const cookie = r.headers.get("set-cookie").split(";")[0];
    const session = await (await fetch(base + "/web/session", { headers: { Cookie: cookie } })).json();
    return { cookie, csrf: session.csrfToken };
  }
  const owner = await login("a@bucket.test");
  const as = (workspace, legacy = "false") => ({ workspace, legacy });
  function api(path, body, auth = owner, ctx = as("admin", "true"), extra = {}) {
    const q = new URLSearchParams({ schoolId: a.schoolId, ...ctx, ...extra });
    return fetch(base + "/web" + path + "?" + q, {
      method: body ? "POST" : "GET",
      headers: { Origin: origin, Cookie: auth.cookie, "Content-Type": "application/json", "X-Scholar-CSRF": auth.csrf },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
  async function ok(pending) {
    const r = await pending;
    assert.equal(r.status, 200, await r.clone().text());
    return r.json();
  }
  async function refused(pending, status, error) {
    const r = await pending;
    assert.equal(r.status, status, await r.clone().text());
    if (error) assert.equal((await r.json()).error, error);
  }

  const profile = await ok(api("/institution"));
  await ok(api("/institution/commands", { operationId: randomUUID(), version: profile.version, profile: { ...profile.profile, abbreviation: "EXT" } }));
  const theory = randomUUID(),
    practical = randomUUID(),
    courseId = randomUUID();
  await ok(
    api("/courses/commands", {
      operationId: randomUUID(),
      action: "course.create",
      subjectId: courseId,
      version: 0,
      input: {
        name: "Professional Barista Course",
        description: "",
        duration: "5 weeks",
        feeMinor: 3500000,
        color: "brown",
        exams: [
          { id: theory, name: "Theory", weight: 40 },
          { id: practical, name: "Practical", weight: 60 },
        ],
      },
    }),
  );
  const cash = (await ok(api("/payment-methods"))).rows.find((m) => m.name === "Cash").id;
  const today = admissionDay();
  const admitted = await ok(
    api("/student-admissions/commands", {
      operationId: randomUUID(),
      admission: {
        courseId,
        cohortId: null,
        admissionDate: today,
        cohortStartDate: "",
        upfrontFeeMinor: 1000000,
        paymentMethod: cash,
        transactionCode: "",
        firstName: "Amina",
        lastName: "Njoroge",
        gender: "female",
        birthDate: "2001-04-12",
        religion: "",
        nationality: "Kenyan",
        email: "amina@extra.test",
        phone: "0712345601",
        nationalId: "ID100001",
        emergencyContact: { firstName: "Mary", lastName: "W", relation: "Mother", phone: "0722000111" },
      },
    }),
  );
  const studentId = admitted.studentId;
  const student = await login("amina@extra.test", "0712345601");
  const S = as("student");
  await t.test("uploads go to the bucket and are served back through Scholar", async () => {
    const pdf = Buffer.from("%PDF-1.4\n%%EOF\n");
    const upload = () =>
      api("/student-documents/commands", { action: "document.upload", input: { studentId, kind: "national_id", name: "ID.pdf", contentType: "application/pdf", data: pdf.toString("base64") } });
    const done = await ok(upload());
    const row = (await pool.query("SELECT data,storage_key FROM student_documents WHERE id=$1", [done.id])).rows[0];
    assert.equal(row.data, null);
    assert.equal(row.storage_key, `schools/${a.schoolId}/student-documents/${done.id}`);
    assert.deepEqual(objects.get("/scholar/" + row.storage_key), pdf);
    const file = await api("/student-documents/file", null, owner, as("admin", "true"), { id: done.id });
    assert.deepEqual(Buffer.from(await file.arrayBuffer()), pdf);
    await refused(api("/student-documents/file", null, student, S, { id: done.id }), 403);
    down = true;
    await refused(upload(), 503, "FILE_STORAGE_UNAVAILABLE");
    await refused(api("/student-documents/file", null, owner, as("admin", "true"), { id: done.id }), 503, "FILE_STORAGE_UNAVAILABLE");
    down = false;
    assert.equal((await ok(api("/student-documents", null, owner, as("admin", "true"), { studentId }))).rows.length, 1, "a failed upload leaves no row");
  });
});

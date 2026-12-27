import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import sharp from "sharp";
import { postgresFixture } from "./postgres-fixture.js";
import { migrate } from "../src/database.js";
import { createService } from "../src/service.js";
import { createApp } from "../src/app.js";

test("a branded school's installed app: manifest and square icons at public URLs", { timeout: 180000 }, async (t) => {
  const { pool, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const service = createService(pool),
    password = "Scholar app install fixture password!";
  // The manifest needs only the school (with its address) and its profile.
  const owner = await service.provision({ schoolName: "Owner school", email: "a@install.test", name: "Owner A", password });
  const a = { schoolId: randomUUID(), ownerId: owner.ownerId };
  await pool.query("INSERT INTO schools(id,name,slug) VALUES($1,'Install A','install-a')", [a.schoolId]);
  const socket = createServer();
  await new Promise((r) => socket.listen(0, "127.0.0.1", r));
  const port = socket.address().port,
    origin = "http://localhost:" + port;
  await new Promise((r) => socket.close(r));
  const server = createApp({ service, webOnly: true, webOrigin: origin, authLimit: 100 });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  cleanup.push(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });
  const base = "http://127.0.0.1:" + server.address().port;
  // As Android fetches them: no Origin, no cookie.
  const manifest = async () => {
    const r = await fetch(base + "/web/public/manifest?school=" + a.schoolId);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /^application\/manifest\+json/);
    return r.json();
  };

  await t.test("without a logo or favicon the manifest keeps School Desk's icons", async () => {
    const m = await manifest();
    assert.equal(m.start_url, `http://install-a.localhost:${port}/`);
    assert.equal(m.name, "Install A");
    assert.deepEqual(m.icons.map((i) => i.src), [`http://install-a.localhost:${port}/icon-192.png`, `http://install-a.localhost:${port}/icon-512.png`]);
    assert.equal((await fetch(base + `/web/public/app-icon?school=${a.schoolId}&size=192`)).status, 404);
  });

  await t.test("with a favicon, the short name and square icons drawn from it", async () => {
    // A wide image: the icon must still come out square.
    const png = await sharp({ create: { width: 300, height: 150, channels: 3, background: "#cc2200" } }).png().toBuffer();
    await pool.query(
      `INSERT INTO institution_profiles(school_id,version,payload,updated_by) VALUES($1,1,$2,$3)
       ON CONFLICT (school_id) DO UPDATE SET payload=institution_profiles.payload||$2, version=institution_profiles.version+1`,
      [a.schoolId, { name: "Install Academy", shortName: "INSTALL", favicon: "data:image/png;base64," + png.toString("base64") }, a.ownerId],
    );
    const m = await manifest();
    assert.deepEqual([m.name, m.short_name, m.display], ["Install Academy", "INSTALL", "standalone"]);
    assert.deepEqual(m.icons.map((i) => [i.sizes, i.purpose]), [["192x192", "any"], ["512x512", "any"], ["512x512", "maskable"]]);
    for (const size of [192, 512]) {
      const icon = m.icons.find((i) => i.sizes === `${size}x${size}`);
      assert.ok(icon.src.startsWith(base + "/web/public/app-icon?"));
      const r = await fetch(icon.src);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get("content-type"), "image/png");
      assert.match(r.headers.get("cache-control"), /immutable/);
      const meta = await sharp(Buffer.from(await r.arrayBuffer())).metadata();
      assert.deepEqual([meta.width, meta.height, meta.format], [size, size, "png"]);
    }
  });

  await t.test("bad sizes and unknown schools are refused", async () => {
    assert.equal((await fetch(base + `/web/public/app-icon?school=${a.schoolId}&size=300`)).status, 400);
    assert.equal((await fetch(base + `/web/public/manifest?school=${randomUUID()}`)).status, 404);
    assert.equal((await fetch(base + "/web/public/manifest?school=nope")).status, 400);
  });
});

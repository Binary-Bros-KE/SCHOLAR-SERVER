import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve, basename } from 'node:path';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import EmbeddedPostgres from 'embedded-postgres';
import { createPool, migrate, loadMigrations } from '../src/database.js';
import { createService } from '../src/service.js';
import { createApp } from '../src/app.js';
import { hashToken } from '../src/security.js';

async function availablePort() {
  const listener = createServer();
  await new Promise((resolve, reject) => { listener.once('error', reject); listener.listen(0, '127.0.0.1', resolve); });
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  return port;
}

test('Phase 3 foundation against real PostgreSQL', { timeout: 120_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'scholar-pg-test-'));
  const port = await availablePort();
  const databasePassword = randomBytes(24).toString('hex');
  const logs = [];
  const postgres = new EmbeddedPostgres({
    databaseDir: join(directory, 'cluster'), port, user: 'scholar_test', password: databasePassword,
    authMethod: 'scram-sha-256', persistent: true, autoRehydrateSymlinks: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1'],
    onLog: (line) => { logs.push(String(line)); if (logs.length > 30) logs.shift(); },
    onError: (line) => logs.push(String(line)),
  });
  let pool;
  let server;
  t.after(async () => {
    if (server?.listening) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    await pool?.end();
    await postgres.stop();
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('scholar-pg-test-')) {
      throw new Error('Refusing cleanup outside isolated PostgreSQL test directory');
    }
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  try { await postgres.initialise(); await postgres.start(); }
  catch (error) { throw new Error(`Isolated PostgreSQL could not start: ${error}\n${logs.join('\n')}`); }
  const connectionString = `postgresql://scholar_test:${databasePassword}@127.0.0.1:${port}/postgres`;
  pool = createPool(connectionString);
  console.log(`PostgreSQL integration engine: ${(await pool.query('SELECT version()')).rows[0].version}`);

  await t.test('migration startup, concurrency, checksums, rollback and downgrade protection', async () => {
    const base = await loadMigrations();
    await Promise.all([migrate(pool), migrate(pool)]);
    await assert.rejects(() => migrate(pool, [...base, { version: base.length + 1, name: 'next-broken.sql', sql: 'CREATE TABLE partial_upgrade(id int); INSERT INTO missing_table VALUES(1);' }]));
    assert.equal((await pool.query("SELECT to_regclass('partial_upgrade') AS relation")).rows[0].relation, null);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS count FROM schema_migrations')).rows[0].count, base.length);
    await assert.rejects(() => migrate(pool, [{ ...base[0], sql: base[0].sql + '\n-- changed' }, ...base.slice(1)]), /mismatch/);
    await assert.rejects(() => migrate(pool, []), /newer/);
    await migrate(pool);
  });

  const service = createService(pool);
  const password = 'Scholar Test Password 2026!';
  const alpha = await service.provision({ schoolId: randomUUID(), schoolName: 'Alpha School', email: 'owner.alpha@example.test', name: 'Alpha Owner', password });
  const beta = await service.provision({ schoolName: 'Beta School', email: 'owner.beta@example.test', name: 'Beta Owner', password });
  await t.test('operator command provisions from stdin and never prints submitted credentials', async () => {
    const command = fileURLToPath(new URL('../src/admin.js', import.meta.url));
    const input = { schoolName: 'Operator School', email: 'operator@example.test', name: 'Operator', password };
    const result = spawnSync(process.execPath, [command, 'provision'], {
      input: JSON.stringify(input), env: { ...process.env, DATABASE_URL: connectionString }, encoding: 'utf8', timeout: 15_000,
    });
    assert.equal(result.status, 0, result.stderr);
    const provisioned = JSON.parse(result.stdout);
    assert.equal((await pool.query('SELECT name FROM schools WHERE id = $1', [provisioned.schoolId])).rows[0].name, 'Operator School');
    assert.equal(result.stdout.includes(password), false);
    assert.equal(result.stderr.includes(databasePassword), false);
    const duplicate = spawnSync(process.execPath, [command, 'provision'], {
      input: JSON.stringify({ ...input, schoolId: provisioned.schoolId }), env: { ...process.env, DATABASE_URL: connectionString }, encoding: 'utf8', timeout: 15_000,
    });
    assert.equal(duplicate.status, 1);
    assert.equal(duplicate.stderr.includes(password), false);
  });
  server = createApp({ service, authLimit: 200, logger: { error() {} } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function api(path, { method = 'GET', token, body, headers = {} } = {}) {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: response.status === 204 ? null : await response.json(), response };
  }
  async function login(email) {
    const result = await api('/v1/auth/login', { method: 'POST', body: { email, password } });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    return result.body.accessToken;
  }
  const ownerToken = await login('OWNER.ALPHA@EXAMPLE.TEST');
  const betaToken = await login('owner.beta@example.test');
  const schoolPath = `/v1/schools/${alpha.schoolId}`;
  let staffToken;
  let staffId;
  let adminToken;
  let adminId;
  let viewerToken;
  let staffDevice;

  await t.test('provisioning is atomic and authentication tokens are hashed and expire', async () => {
    await assert.rejects(() => service.provision({ schoolId: alpha.schoolId, schoolName: 'Duplicate', email: 'orphan@example.test', name: 'Rollback', password }));
    assert.equal((await pool.query('SELECT 1 FROM users WHERE email = $1', ['orphan@example.test'])).rowCount, 0);
    assert.equal((await api('/ready')).status, 200);
    assert.equal((await api('/v1/me')).status, 401);
    assert.equal((await api('/v1/me', { token: randomBytes(32).toString('base64url') })).status, 401);
    for (const email of ['unknown@example.test', 'owner.alpha@example.test']) {
      const result = await api('/v1/auth/login', { method: 'POST', body: { email, password: 'Incorrect Long Password!' } });
      assert.equal(result.status, 401);
      assert.equal(result.body.error, 'INVALID_CREDENTIALS');
    }
    const me = await api('/v1/me', { token: ownerToken });
    assert.equal(me.body.schools[0].schoolId, alpha.schoolId);
    assert.equal(me.body.schools[0].role, 'owner');
    const stored = (await pool.query('SELECT * FROM sessions WHERE token_hash = $1', [hashToken(ownerToken)])).rows[0];
    assert.notEqual(stored.token_hash, ownerToken);
    assert.equal((await pool.query('SELECT password_hash FROM users WHERE id = $1', [alpha.ownerId])).rows[0].password_hash.startsWith('scrypt$'), true);
    const expired = await login('owner.alpha@example.test');
    await pool.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [hashToken(expired)]);
    assert.equal((await api('/v1/me', { token: expired })).status, 401);
  });

  async function inviteAndJoin(email, role) {
    const invite = await api(`${schoolPath}/invitations`, { method: 'POST', token: ownerToken, body: { email, role } });
    assert.equal(invite.status, 201);
    const joined = await api('/v1/auth/accept-invitation', { method: 'POST', body: { invitationToken: invite.body.invitationToken, name: email, password } });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    return { token: await login(email), id: joined.body.userId, invitation: invite.body };
  }

  await t.test('single-use invitations enroll staff, admins and viewers into the same school', async () => {
    const staff = await inviteAndJoin('staff@example.test', 'staff');
    staffToken = staff.token; staffId = staff.id;
    const admin = await inviteAndJoin('admin@example.test', 'admin');
    adminToken = admin.token; adminId = admin.id;
    viewerToken = (await inviteAndJoin('viewer@example.test', 'viewer')).token;
    assert.equal((await api(`${schoolPath}`, { token: staffToken })).body.id, alpha.schoolId);
    assert.equal((await api('/v1/auth/accept-invitation', { method: 'POST', body: { invitationToken: staff.invitation.invitationToken, name: 'Reuse', password } })).status, 409);
    const invite = await api(`${schoolPath}/invitations`, { method: 'POST', token: ownerToken, body: { email: 'concurrent@example.test', role: 'staff' } });
    const results = await Promise.all([1, 2].map(() => api('/v1/auth/accept-invitation', { method: 'POST', body: { invitationToken: invite.body.invitationToken, name: 'Concurrent', password } })));
    assert.deepEqual(results.map((result) => result.status).sort(), [201, 409]);
  });

  await t.test('school isolation and roles reject forged scope and privilege escalation', async () => {
    for (const resource of ['', '/members', '/devices', '/audit']) {
      assert.equal((await api(`/v1/schools/${beta.schoolId}${resource}`, { token: ownerToken })).status, 403);
    }
    assert.equal((await api(`/v1/schools/${beta.schoolId}/invitations`, { method: 'POST', token: ownerToken, body: { email: 'bad@example.test', role: 'admin' } })).status, 403);
    for (const token of [staffToken, viewerToken]) {
      assert.equal((await api(`${schoolPath}/members`, { token })).status, 403);
      assert.equal((await api(`${schoolPath}/invitations`, { method: 'POST', token, body: { email: 'bad@example.test', role: 'admin' } })).status, 403);
      assert.equal((await api(`${schoolPath}/members/${adminId}`, { method: 'PATCH', token, body: { active: false } })).status, 403);
    }
    assert.equal((await api(`${schoolPath}/invitations`, { method: 'POST', token: ownerToken, body: { email: 'bad@example.test', role: 'owner' } })).status, 400);
    assert.equal((await api(`${schoolPath}/invitations`, { method: 'POST', token: ownerToken, body: { email: 'bad@example.test', role: 'staff', schoolId: beta.schoolId } })).status, 400);
    assert.equal((await api(`${schoolPath}/members/${alpha.ownerId}`, { method: 'PATCH', token: adminToken, body: { active: false } })).status, 403);
    assert.equal((await api(`${schoolPath}/members/${adminId.toUpperCase()}`, { method: 'PATCH', token: adminToken, body: { active: false } })).status, 409);
    assert.equal((await api(`${schoolPath}/members/${beta.ownerId}`, { method: 'PATCH', token: adminToken, body: { active: false } })).status, 404);
  });

  await t.test('invitations expire, revoke, and cannot overwrite existing user passwords', async () => {
    const input = { email: 'staff@example.test', role: 'viewer' };
    const invitation = await api(`/v1/schools/${beta.schoolId}/invitations`, { method: 'POST', token: betaToken, body: input });
    assert.equal((await api('/v1/auth/accept-invitation', { method: 'POST', body: { invitationToken: invitation.body.invitationToken, name: 'Impersonator', password: 'Different Long Password!' } })).status, 401);
    assert.equal((await api('/v1/auth/accept-invitation', { method: 'POST', body: { invitationToken: invitation.body.invitationToken, name: 'Existing Staff', password } })).status, 201);
    assert.equal((await api('/v1/me', { token: staffToken })).body.schools.length, 2);
    for (const reason of ['expired', 'revoked']) {
      const invite = await api(`${schoolPath}/invitations`, { method: 'POST', token: ownerToken, body: { email: `${reason}@example.test`, role: 'staff' } });
      if (reason === 'expired') await pool.query("UPDATE invitations SET expires_at = now() - interval '1 second' WHERE id = $1", [invite.body.id]);
      else assert.equal((await api(`${schoolPath}/invitations/${invite.body.id}`, { method: 'DELETE', token: ownerToken })).status, 204);
      assert.equal((await api('/v1/auth/accept-invitation', { method: 'POST', body: { invitationToken: invite.body.invitationToken, name: 'Denied', password } })).status, 409);
    }
  });

  await t.test('devices bind credentials to school and user and reject device-ID takeover', async () => {
    const deviceId = randomUUID();
    const registered = await api(`${schoolPath}/devices`, { method: 'POST', token: staffToken, body: { deviceId, name: 'Office laptop' } });
    assert.equal(registered.status, 201);
    staffDevice = registered.body;
    const headers = { 'X-Scholar-Device-Id': deviceId, 'X-Scholar-Device-Token': staffDevice.deviceToken };
    assert.equal((await api(`${schoolPath}/device`, { token: staffToken, headers })).status, 200);
    assert.equal((await api(`${schoolPath}/device`, { token: ownerToken, headers })).status, 401);
    assert.equal((await api(`${schoolPath}/devices`, { method: 'POST', token: ownerToken, body: { deviceId, name: 'Takeover' } })).status, 409);
    assert.equal((await api(`/v1/schools/${beta.schoolId}/device`, { token: staffToken, headers })).status, 401);
    assert.equal((await api(`${schoolPath}/device`, { token: staffToken, headers: { ...headers, 'X-Scholar-Device-Token': randomBytes(32).toString('base64url') } })).status, 401);
    const devices = (await api(`${schoolPath}/devices`, { token: ownerToken })).body.devices;
    assert.equal(devices.length, 1);
    assert.equal(JSON.stringify(devices).includes(staffDevice.deviceToken), false);
    const stored = (await pool.query('SELECT token_hash FROM devices WHERE school_id = $1 AND id = $2', [alpha.schoolId, deviceId])).rows[0];
    assert.equal(stored.token_hash, hashToken(staffDevice.deviceToken));
  });

  await t.test('failed audit write rolls back device registration and its credential', async () => {
    await pool.query(`CREATE FUNCTION block_device_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.event = 'device.registered' THEN RAISE EXCEPTION 'audit unavailable'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER fail_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION block_device_audit()`);
    const deviceId = randomUUID();
    assert.equal((await api(`${schoolPath}/devices`, { method: 'POST', token: ownerToken, body: { deviceId, name: 'Rollback' } })).status, 500);
    assert.equal((await pool.query('SELECT 1 FROM devices WHERE id = $1', [deviceId])).rowCount, 0);
    await pool.query('DROP TRIGGER fail_audit ON audit_events; DROP FUNCTION block_device_audit()');
  });

  await t.test('revocation and membership changes apply immediately and remain school scoped', async () => {
    assert.equal((await api(`${schoolPath}/devices/${staffDevice.deviceId}`, { method: 'DELETE', token: betaToken })).status, 403);
    assert.equal((await api(`${schoolPath}/devices/${staffDevice.deviceId}`, { method: 'DELETE', token: ownerToken })).status, 204);
    const headers = { 'X-Scholar-Device-Id': staffDevice.deviceId, 'X-Scholar-Device-Token': staffDevice.deviceToken };
    assert.equal((await api(`${schoolPath}/device`, { token: staffToken, headers })).status, 401);
    const invitation = await api(`${schoolPath}/invitations`, { method: 'POST', token: adminToken, body: { email: 'from-admin@example.test', role: 'staff' } });
    assert.equal((await api(`${schoolPath}/members/${adminId}`, { method: 'PATCH', token: ownerToken, body: { role: 'viewer' } })).status, 200);
    assert.equal((await api(`${schoolPath}/invitations`, { method: 'POST', token: adminToken, body: { email: 'denied@example.test', role: 'staff' } })).status, 403);
    assert.equal((await api('/v1/auth/accept-invitation', { method: 'POST', body: { invitationToken: invitation.body.invitationToken, name: 'Denied', password } })).status, 409);
    assert.equal((await api(`${schoolPath}/members/${staffId}`, { method: 'PATCH', token: ownerToken, body: { active: false } })).status, 200);
    assert.equal((await api(`${schoolPath}`, { token: staffToken })).status, 403);
    assert.equal((await api(`/v1/schools/${beta.schoolId}`, { token: staffToken })).status, 200);
  });

  await t.test('audit is ordered, paginated, isolated and contains no credentials', async () => {
    const events = (await api(`${schoolPath}/audit`, { token: ownerToken })).body.events;
    assert.ok(events.some((event) => event.event === 'device.revoked'));
    assert.ok(events.some((event) => event.event === 'membership.changed'));
    const after = events[0].sequence;
    const page = (await api(`${schoolPath}/audit?after=${after}`, { token: ownerToken })).body.events;
    assert.equal(page.length, events.length - 1);
    for (const secret of [password, ownerToken, staffDevice.deviceToken, 'password_hash', 'token_hash']) assert.equal(JSON.stringify(events).includes(secret), false);
    assert.equal((await api(`${schoolPath}/audit?after=invalid`, { token: ownerToken })).status, 400);
    assert.equal((await api('/v1/auth/logout', { method: 'POST', token: viewerToken })).status, 204);
    assert.equal((await api('/v1/me', { token: viewerToken })).status, 401);
  });

  await t.test('malformed requests are bounded and auth attempts are rate limited', async () => {
    for (const [body, type, status] of [['{', 'application/json', 400], ['{}', 'text/plain', 415], ['x'.repeat(33_000), 'application/json', 413]]) {
      const response = await fetch(`${base}/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': type }, body });
      assert.equal(response.status, status);
      await response.arrayBuffer();
    }
    const limited = createApp({ service, authLimit: 1 });
    await new Promise((resolve) => limited.listen(0, '127.0.0.1', resolve));
    try {
      const loginURL = `http://127.0.0.1:${limited.address().port}/v1/auth/login`;
      for (const expected of [400, 429]) {
        const response = await fetch(loginURL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        assert.equal(response.status, expected);
        if (expected === 429) assert.equal(response.headers.get('Retry-After'), '60');
        await response.arrayBuffer();
      }
    } finally { limited.closeAllConnections(); await new Promise((resolve) => limited.close(resolve)); }
  });

  await t.test('PostgreSQL restart retains identities, permissions, sessions and revoked devices', async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await pool.end(); pool = undefined;
    await postgres.stop();
    await postgres.start();
    pool = createPool(connectionString);
    await migrate(pool);
    const recovered = createService(pool);
    assert.equal((await recovered.getSchool(ownerToken, alpha.schoolId)).name, 'Alpha School');
    await assert.rejects(() => recovered.getSchool(staffToken, alpha.schoolId), (error) => error.status === 403);
    assert.equal((await recovered.listDevices(ownerToken, alpha.schoolId))[0].revokedAt !== null, true);
    assert.ok((await recovered.listAudit(ownerToken, alpha.schoolId)).length > 1);
  });
});

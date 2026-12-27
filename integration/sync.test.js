import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { postgresFixture } from './postgres-fixture.js';
import { migrate, loadMigrations } from '../src/database.js';
import { createService } from '../src/service.js';
import { createApp } from '../src/app.js';
import { openLocalStore } from '../test-support/database-sqlite/src/index.js';
import { createCloudAccount, createSyncClient, createHttpTransport } from '../test-support/sync-engine/src/index.js';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, readFile, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createOfflineSigner } from '../src/offline-signer.js';
import { members } from './member-fixture.js';

function memoryVault() {
  let saved;
  return { read: () => saved ? structuredClone(saved) : null, write: (value) => { saved = structuredClone(value); }, clear: () => { saved = null; } };
}

test('Phase 4 two-device synchronization over HTTP, SQLite and PostgreSQL', { timeout: 300_000 }, async (t) => {
  const fixture = await postgresFixture(t);
  const { pool, directory, cleanup } = fixture;
  const baseMigrations = await loadMigrations();
  await t.test('upgrades existing Phase 3 schools into a resumable initial change feed', async () => {
    await migrate(pool, baseMigrations.slice(0, 1));
    const schoolId = randomUUID();
    await pool.query('INSERT INTO schools(id, name) VALUES ($1, $2)', [schoolId, 'Existing school']);
    await migrate(pool);
    const feed = (await pool.query('SELECT record FROM sync_changes WHERE school_id = $1', [schoolId])).rows;
    assert.equal(feed.length, 1);
    assert.equal(feed[0].record.payload.name, 'Existing school');
  });
  const service = createService(pool, { offlineSigner: createOfflineSigner() });
  const password = 'Scholar Sync Test Password!';
  const ownerEmail = 'owner@sync.example.test';
  const school = await service.provision({ schoolName: 'Sync School', email: ownerEmail, name: 'Owner', password });
  const other = await service.provision({ schoolName: 'Other School', email: 'other@sync.example.test', name: 'Other', password });
  const server = createApp({ service, authLimit: 200, logger: { error() {} } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const serverOrigin = `http://127.0.0.1:${server.address().port}`;
  function device(name, fetchImpl = fetch) {
    const filename = join(directory, `${name}.sqlite`);
    const vault = memoryVault();
    const value = { filename, vault, store: openLocalStore(filename), account: null };
    cleanup.push(() => value.store.close());
    value.account = createCloudAccount({ store: value.store, vault, fetchImpl });
    value.reopen = (implementation = fetch) => {
      value.store.close(); value.store = openLocalStore(filename);
      value.account = createCloudAccount({ store: value.store, vault, fetchImpl: implementation });
    };
    value.connect = (email = ownerEmail) => value.account.connect({ serverUrl: serverOrigin, email, password, schoolId: school.schoolId, deviceName: name });
    return value;
  }
  const a = device('device-a');
  const b = device('device-b');
  let noteId;
  await t.test('two fresh installations enroll with one authorized school identity', async () => {
    await a.connect(); await b.connect();
    assert.equal(a.store.getIdentity().schoolId, school.schoolId);
    assert.equal(b.store.getIdentity().schoolId, school.schoolId);
    assert.notEqual(a.store.getIdentity().deviceId, b.store.getIdentity().deviceId);
    assert.equal((await a.account.sync()).state, 'synced');
    assert.equal((await b.account.sync()).state, 'synced');
    assert.equal(a.store.getSchool().serverVersion, 1);
    assert.equal(a.store.getSyncState().cursor, '1');
    assert.equal(a.store.getSyncState().pending, 0);
  });

  await t.test('multiple offline revisions survive restart and rebase only after their own acknowledgements', async () => {
    noteId = a.store.saveNote('First offline revision').entityId;
    a.store.saveNote('Second offline revision', noteId);
    const frozen = a.store.prepareNextChange();
    a.reopen();
    assert.deepEqual(a.store.prepareNextChange(), frozen);
    assert.equal((await a.account.sync()).state, 'synced');
    assert.equal((await b.account.sync()).state, 'synced');
    assert.equal(b.store.listNotes()[0].payload.text, 'Second offline revision');
    assert.equal(b.store.listNotes()[0].version, 2);
    assert.equal(a.store.getSyncState().pending, 0);
  });

  await t.test('lost acknowledgement retries the identical frozen request without duplicate application', async () => {
    a.store.saveNote('Committed but response lost', noteId);
    let drop = true;
    const unreliableFetch = async (url, options) => {
      const response = await fetch(url, options);
      if (drop && String(url).endsWith('/sync/push')) {
        drop = false; await response.arrayBuffer(); throw new Error('Simulated dropped response');
      }
      return response;
    };
    a.reopen(unreliableFetch);
    await assert.rejects(() => a.account.sync(), /dropped response/);
    const wire = a.store.prepareNextChange();
    a.store.saveNote('New edit while response is unknown', noteId);
    a.reopen();
    assert.deepEqual(a.store.prepareNextChange(), wire);
    assert.equal((await a.account.sync()).state, 'synced');
    const applications = (await pool.query('SELECT count(*)::int AS n FROM sync_changes WHERE school_id = $1 AND operation_id = $2', [school.schoolId, wire.operationId])).rows[0].n;
    assert.equal(applications, 1);
    await b.account.sync();
    assert.equal(b.store.listNotes()[0].payload.text, 'New edit while response is unknown');
    assert.equal(b.store.listNotes()[0].version, 4);
  });

  await t.test('competing edits preserve local work, allow other records to sync, and require explicit resolution', async () => {
    a.store.renameSchool('Edited by A'); b.store.renameSchool('Edited by B');
    assert.equal((await a.account.sync()).state, 'synced');
    assert.equal((await b.account.sync()).state, 'conflicts');
    assert.equal(b.store.getSchool().name, 'Edited by B');
    const conflict = b.store.listConflicts()[0];
    assert.equal(conflict.remote.payload.name, 'Edited by A');
    b.store.renameSchool('B latest retained revision');
    const independent = b.store.saveNote('Independent record while school conflicts');
    assert.equal((await b.account.sync()).state, 'conflicts');
    await a.account.sync();
    assert.ok(a.store.listNotes().some((note) => note.entityId === independent.entityId));
    b.reopen();
    assert.equal(b.store.listConflicts().length, 1);
    b.store.resolveConflict(conflict.operationId, 'local');
    assert.notEqual(b.store.prepareNextChange().operationId, conflict.operationId);
    assert.equal((await b.account.sync()).state, 'synced');
    await a.account.sync();
    assert.equal(a.store.getSchool().name, 'B latest retained revision');
  });

  await t.test('tombstones reach disconnected devices and a stale edit cannot silently resurrect deleted records', async () => {
    a.store.saveNote('Stale offline edit', noteId);
    b.store.deleteNote(noteId);
    assert.equal((await b.account.sync()).state, 'synced');
    assert.equal((await a.account.sync()).state, 'conflicts');
    const conflict = a.store.listConflicts()[0];
    assert.equal(conflict.remote.deleted, true);
    assert.ok(a.store.listNotes().some((note) => note.payload.text === 'Stale offline edit'));
    a.store.resolveConflict(conflict.operationId, 'remote');
    assert.equal((await a.account.sync()).state, 'synced');
    assert.equal(a.store.listNotes().some((note) => note.entityId === noteId), false);
    assert.equal(a.store.getSyncState().pending, 0);
    b.reopen(); await b.account.sync();
    assert.equal(b.store.listNotes().some((note) => note.entityId === noteId), false);
  });

  await t.test('concurrent pushes and repeated delivery preserve a contiguous committed feed', async () => {
    const x = a.store.saveNote('Concurrent A').entityId;
    const y = b.store.saveNote('Concurrent B').entityId;
    const wire = a.store.prepareNextChange();
    const transportA = createHttpTransport(a.vault.read());
    const duplicates = await Promise.all([1, 2].map(() => transportA.request(`/v1/schools/${school.schoolId}/sync/push`, {
      method: 'POST', body: { protocolVersion: 1, change: wire },
    })));
    assert.deepEqual(duplicates[0], duplicates[1]);
    a.store.applyPushResponse(duplicates[0]);
    await Promise.all([a.account.sync(), b.account.sync()]);
    await a.account.sync(); await b.account.sync();
    for (const value of [a, b]) {
      assert.ok(value.store.listNotes().some((note) => note.entityId === x));
      assert.ok(value.store.listNotes().some((note) => note.entityId === y));
    }
    await assert.rejects(() => transportA.request(`/v1/schools/${school.schoolId}/sync/push`, {
      method: 'POST', body: { protocolVersion: 1, change: { ...wire, payload: { text: 'Reused ID with different content' } } },
    }), (error) => error.status === 409 && error.code === 'OPERATION_REUSED');
    const rows = (await pool.query('SELECT sequence::text FROM sync_changes WHERE school_id = $1 ORDER BY sync_changes.sequence', [school.schoolId])).rows;
    assert.deepEqual(rows.map((row) => row.sequence), rows.map((_row, index) => String(index + 1)));
  });

  await t.test('bounded first sync resumes from its durable cursor across restarts', async () => {
    const c = device('device-c'); await c.connect();
    function bounded() { return createSyncClient({ store: c.store, transport: createHttpTransport(c.vault.read()), schoolId: school.schoolId, pageSize: 1, maxPullPages: 1 }); }
    assert.equal((await bounded().sync()).state, 'pending');
    const cursor = c.store.getSyncState().cursor;
    assert.equal(cursor, '1');
    c.reopen(); assert.equal(c.store.getSyncState().cursor, cursor);
    for (let index = 0; index < 100; index++) { if ((await bounded().sync()).state === 'synced') break; }
    assert.equal(c.store.getSchool().name, a.store.getSchool().name);
    assert.deepEqual(c.store.listNotes().map((note) => note.payload), a.store.listNotes().map((note) => note.payload));
  });

  await t.test('pull application and cursor advancement roll back together on a local write failure', async () => {
    const d = device('device-d'); await d.connect();
    const raw = new DatabaseSync(d.filename);
    try {
      raw.exec("CREATE TRIGGER fail_cursor BEFORE UPDATE ON sync_state BEGIN SELECT RAISE(ABORT, 'cursor failure'); END");
      await assert.rejects(() => d.account.sync(), /cursor failure/);
      assert.equal(d.store.getSyncState().cursor, '0');
      assert.equal(d.store.getSchool().serverVersion, 0);
      assert.equal(d.store.listNotes().length, 0);
      raw.exec('DROP TRIGGER fail_cursor');
      assert.equal((await d.account.sync()).state, 'synced');
    } finally { raw.close(); }
  });

  await t.test('failed server transaction leaves no receipt, record or consumed change cursor', async () => {
    const before = (await pool.query('SELECT sequence::text FROM sync_heads WHERE school_id = $1', [school.schoolId])).rows[0].sequence;
    const note = a.store.saveNote('Retry after server rollback');
    await pool.query(`CREATE FUNCTION fail_sync_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.event = 'sync.applied' THEN RAISE EXCEPTION 'audit failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER block_sync_audit BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION fail_sync_audit()`);
    try {
      await assert.rejects(() => a.account.sync(), (error) => error.status === 500);
      const wire = a.store.prepareNextChange();
      assert.equal((await pool.query('SELECT 1 FROM sync_receipts WHERE operation_id = $1', [wire.operationId])).rowCount, 0);
      assert.equal((await pool.query('SELECT 1 FROM sync_records WHERE entity_id = $1', [note.entityId])).rowCount, 0);
      assert.equal((await pool.query('SELECT sequence::text FROM sync_heads WHERE school_id = $1', [school.schoolId])).rows[0].sequence, before);
    } finally { await pool.query('DROP TRIGGER block_sync_audit ON audit_events; DROP FUNCTION fail_sync_audit()'); }
    assert.equal((await a.account.sync()).state, 'synced');
  });

  await t.test('enrollment refuses another local school or server and preserves pending edits', async () => {
    const wrong = device('wrong-school');
    wrong.store.initializeSchool('Unsynced local school');
    const pending = wrong.store.listPendingChanges();
    await assert.rejects(() => wrong.connect(), /ENROLLMENT_MISMATCH/);
    assert.deepEqual(wrong.store.listPendingChanges(), pending);
    assert.equal(wrong.store.getBinding(), null);
    assert.throws(() => a.store.enrollSchool({ schoolId: school.schoolId, name: 'Different origin', serverOrigin: 'https://different.example.test' }), /ENROLLMENT_MISMATCH/);
  });

  await t.test('a Phase 2 school keeps its local queue when enrolling under the same provisioned UUID', async () => {
    const legacy = device('phase-two-school');
    const profile = legacy.store.initializeSchool('Legacy name');
    legacy.store.renameSchool('Legacy pending edit');
    await service.provision({ schoolId: profile.id, schoolName: 'Legacy name', email: ownerEmail, name: 'Owner', password });
    const operations = legacy.store.listPendingChanges().map((change) => change.operationId);
    await legacy.account.connect({ serverUrl: serverOrigin, email: ownerEmail, password, schoolId: profile.id, deviceName: 'Legacy laptop' });
    assert.deepEqual(legacy.store.listPendingChanges().map((change) => change.operationId), operations);
    assert.equal((await legacy.account.sync()).state, 'synced');
    assert.equal(legacy.store.getSchool().name, 'Legacy pending edit');
    assert.equal(legacy.store.getSchool().serverVersion, 2);
  });

  await t.test('sync enforces school scope, device credentials and read-only membership', async () => {
    const ownerToken = a.vault.read().accessToken;
    const invitation = await members(pool).invite(ownerToken, school.schoolId, { email: 'viewer@sync.example.test', role: 'viewer' });
    await members(pool).acceptInvitation({ invitationToken: invitation.invitationToken, name: 'Viewer', password });
    const viewer = device('viewer'); await viewer.connect('viewer@sync.example.test');
    assert.equal((await viewer.account.sync()).state, 'synced');
    viewer.store.saveNote('Viewer must not upload');
    assert.equal((await viewer.account.sync()).state, 'auth-required');
    assert.equal(viewer.store.getSyncState().pending, 1);
    const transport = createHttpTransport(a.vault.read());
    await assert.rejects(() => transport.request(`/v1/schools/${other.schoolId}/sync/pull?after=0`), (error) => error.status === 403);
    await assert.rejects(() => transport.request(`/v1/schools/${school.schoolId}/sync/pull?after=999999`), (error) => error.code === 'CURSOR_AHEAD');
    const credential = a.vault.read();
    const forged = createHttpTransport({ ...credential, deviceToken: b.vault.read().deviceToken });
    await assert.rejects(() => forged.request(`/v1/schools/${school.schoolId}/sync/pull?after=0`), (error) => error.status === 401);
    const change = { operationId: randomUUID(), schoolId: other.schoolId, deviceId: credential.deviceId,
      entityType: 'note', entityId: randomUUID(), operation: 'upsert', baseVersion: 0, localRevision: 1, payload: { text: 'Forged scope' } };
    await assert.rejects(() => transport.request(`/v1/schools/${school.schoolId}/sync/push`, { method: 'POST', body: { protocolVersion: 1, change } }),
      (error) => error.status === 403 && error.code === 'SYNC_SCOPE_MISMATCH');
  });

  await t.test('expired sessions stop upload and preserve the local outbox across restart', async () => {
    const expired = device('expired-session'); await expired.connect();
    expired.store.saveNote('Keep this offline work');
    const credentials = expired.vault.read();
    const { hashToken } = await import('../src/security.js');
    await pool.query("UPDATE sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [hashToken(credentials.accessToken)]);
    assert.equal((await expired.account.sync()).state, 'auth-required');
    expired.reopen();
    assert.equal(expired.store.getSyncState().pending, 1);
    assert.equal(expired.store.listNotes()[0].payload.text, 'Keep this offline work');
    assert.equal((await expired.account.sync()).state, 'auth-required');
  });

  await t.test('sign-in recovery rotates only the same user’s active device and revocation retains unsynced work', async () => {
    const e = device('device-e'); await e.connect(); await e.account.sync();
    const oldToken = e.vault.read().deviceToken;
    await e.account.disconnect();
    await e.connect();
    assert.notEqual(e.vault.read().deviceToken, oldToken);
    const note = e.store.saveNote('Retain on revoked device');
    await service.revokeDevice(a.vault.read().accessToken, school.schoolId, e.store.getIdentity().deviceId);
    assert.equal((await e.account.sync()).state, 'auth-required');
    assert.ok(e.store.listNotes().some((record) => record.entityId === note.entityId));
    assert.equal(e.store.getSyncState().pending, 1);
    await assert.rejects(() => e.connect(), (error) => error.status === 403);
    assert.equal(e.store.getSyncState().pending, 1);
  });

  
});

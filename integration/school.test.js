import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { postgresFixture } from './postgres-fixture.js';
import { migrate } from '../src/database.js';
import { createService } from '../src/service.js';
import { loadOfflineSigner } from '../src/offline-signer.js';
import { createApp } from '../src/app.js';
import { createCloudAccount, createHttpTransport } from '../test-support/sync-engine/src/index.js';
import { openLocalStore } from '../test-support/database-sqlite/src/index.js';
import { members } from './member-fixture.js';

test('Phase 5 school workflow, authorization and domain conflicts across real databases', { timeout: 180_000 }, async (t) => {
  const { pool, directory, cleanup } = await postgresFixture(t);
  await migrate(pool);
  const keyfile = join(directory, 'offline-signing.pem');
  const offlineSigner = loadOfflineSigner(keyfile);
  assert.equal(loadOfflineSigner(keyfile).publicKey, offlineSigner.publicKey);
  const service = createService(pool, { offlineSigner });
  const password = 'Scholar School Workflow Test!';
  const ownerEmail = 'owner@school.example.test';
  const school = await service.provision({ schoolName: 'Flexible School', email: ownerEmail, name: 'Owner', password });
  const server = createApp({ service, authLimit: 200, logger: { error() {} } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanup.push(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const serverOrigin = `http://127.0.0.1:${server.address().port}`;
  function device(name) {
    let saved;
    const vault = { read: () => saved ? structuredClone(saved) : null, write: (value) => { saved = structuredClone(value); }, clear: () => { saved = null; } };
    const value = { filename: join(directory, `${name}.sqlite`), vault, online: true, store: null, account: null };
    function reopen() {
      value.store?.close(); value.store = openLocalStore(value.filename);
      value.account = createCloudAccount({ store: value.store, vault, fetchImpl: async (...args) => {
        if (!value.online) throw new Error('Device is offline');
        await value.beforeFetch?.(...args);
        return fetch(...args);
      } });
    }
    reopen(); cleanup.push(() => value.store.close());
    value.reopen = reopen;
    value.connect = (email = ownerEmail) => value.account.connect({ serverUrl: serverOrigin, email, password, schoolId: school.schoolId, deviceName: name });
    value.save = (type, payload, id) => { value.account.authorize(type); return value.store.saveSchoolRecord(type, payload, id); };
    return value;
  }
  const a = device('owner'); const b = device('staff');
  await a.connect(); await a.account.sync();
  const invitation = await members(pool).invite(a.vault.read().accessToken, school.schoolId, { email: 'staff@school.example.test', role: 'staff' });
  const staff = await members(pool).acceptInvitation({ invitationToken: invitation.invitationToken, name: 'Registrar', password });
  await b.connect('staff@school.example.test'); await b.account.sync();
  let year, classroom, unlimited, student, guardian, admission;
  const studentPayload = (number, name = 'Learner') => ({ admissionNumber: number, firstName: name, lastName: 'Test', birthDate: '2018-02-28', active: true });
  const enroll = (learner, room) => ({ studentId: learner.entityId, classId: room.entityId, academicYearId: year.entityId,
    status: 'active', enrolledOn: '2027-01-15', endedOn: null });

  await t.test('owner configures flexible years, terms and classes and staff receives them', async () => {
    year = a.save('academicYear', { name: '2027', startDate: '2027-01-01', endDate: '2027-12-31', status: 'open' });
    a.save('term', { academicYearId: year.entityId, name: 'Semester A', startDate: '2027-01-01', endDate: '2027-06-30', active: true });
    a.save('term', { academicYearId: year.entityId, name: 'Semester B', startDate: '2027-07-01', endDate: '2027-12-31', active: true });
    classroom = a.save('class', { academicYearId: year.entityId, name: 'Level One', capacity: 1, active: true });
    unlimited = a.save('class', { academicYearId: year.entityId, name: 'Open enrollment', capacity: null, active: true });
    assert.equal((await a.account.sync()).state, 'synced'); await b.account.sync();
    assert.equal(b.store.listSchoolRecords('term').length, 2);
    assert.equal(b.store.listSchoolRecords('class').length, 2);
    assert.throws(() => b.save('academicYear', { ...year.payload, name: '2028' }), /LOCAL_ROLE_FORBIDDEN/);
  });

  await t.test('staff unlocks offline after restart, admits a student and syncs the complete profile', async () => {
    await b.account.setOfflinePin('583941');
    const expiresAt = b.account.getStatus().localAccess.expiresAt;
    b.online = false; b.reopen();
    assert.throws(() => b.account.authorize('read'), /LOCAL_ACCESS_LOCKED/);
    await b.account.unlockOffline('583941');
    student = b.save('student', studentPayload('sch-001', 'Amina'));
    guardian = b.save('guardian', { name: 'Sam Test', phone: '+254700000000', email: null, active: true });
    b.save('studentGuardian', { studentId: student.entityId, guardianId: guardian.entityId, relationship: 'Parent', active: true });
    admission = b.save('enrollment', enroll(student, classroom));
    assert.equal(b.account.getStatus().localAccess.expiresAt, expiresAt);
    const pending = b.store.listPendingChanges(); assert.equal(pending.length, 4);
    await assert.rejects(() => b.account.sync(), /offline/);
    b.reopen(); await b.account.unlockOffline('583941');
    assert.deepEqual(b.store.listPendingChanges(), pending);
    b.online = true;
    assert.equal((await b.account.sync()).state, 'synced'); await a.account.sync();
    const profile = a.store.getStudentProfile(student.entityId);
    assert.equal(profile.student.payload.admissionNumber, 'SCH-001');
    assert.equal(profile.guardians[0].guardian.entityId, guardian.entityId);
    assert.equal(profile.enrollments[0].classroom.entityId, classroom.entityId);
    const before = a.store.getSyncState().pending;
    a.save('student', studentPayload('SCH-001', 'Amina'), student.entityId);
    assert.equal(a.store.getSyncState().pending, before);
  });

  await t.test('two offline admissions with the same number produce a correctable domain conflict', async () => {
    a.save('student', studentPayload('SCH-002', 'First'));
    const duplicate = b.save('student', studentPayload('SCH-002', 'Second'));
    b.save('studentGuardian', { studentId: duplicate.entityId, guardianId: guardian.entityId, relationship: 'Guardian', active: true });
    b.save('enrollment', enroll(duplicate, unlimited));
    assert.equal((await a.account.sync()).state, 'synced');
    assert.equal((await b.account.sync()).state, 'conflicts');
    const conflicts = b.store.listConflicts();
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].reason, 'DUPLICATE_ADMISSION_NUMBER');
    assert.equal(b.store.getStudentProfile(duplicate.entityId).student.payload.firstName, 'Second');
    assert.equal(b.store.getSyncState().pending, 3);
    assert.throws(() => b.store.resolveConflict(conflicts[0].operationId, 'remote'), /DEPENDENT_RECORDS_EXIST/);
    b.save('student', studentPayload('SCH-003', 'Second'), duplicate.entityId);
    b.store.resolveConflict(conflicts[0].operationId, 'local');
    assert.equal((await b.account.sync()).state, 'synced'); await a.account.sync();
    const corrected = a.store.getStudentProfile(duplicate.entityId);
    assert.equal(corrected.student.payload.admissionNumber, 'SCH-003');
    assert.equal(corrected.enrollments[0].enrollment.payload.status, 'active');
    assert.equal(corrected.guardians[0].guardian.entityId, guardian.entityId);
  });

  await t.test('concurrent requests cannot overfill the last class place', async () => {
    const room = a.save('class', { academicYearId: year.entityId, name: 'One remaining place', capacity: 1, active: true });
    await a.account.sync(); await b.account.sync();
    const first = a.save('student', studentPayload('SCH-004'));
    const second = b.save('student', studentPayload('SCH-005'));
    a.save('enrollment', enroll(first, room)); b.save('enrollment', enroll(second, room));
    const results = await Promise.all([a.account.sync(), b.account.sync()]);
    assert.deepEqual(results.map((r) => r.state).sort(), ['conflicts', 'synced']);
    const loser = a.store.listConflicts().length ? a : b;
    const winner = loser === a ? b : a;
    const conflict = loser.store.listConflicts()[0];
    assert.equal(conflict.reason, 'CLASS_CAPACITY_EXCEEDED');
    const count = (await pool.query(`SELECT count(*)::int AS n FROM sync_records WHERE school_id = $1 AND entity_type = 'enrollment'
      AND payload->>'classId' = $2 AND payload->>'status' = 'active'`, [school.schoolId, room.entityId])).rows[0].n;
    assert.equal(count, 1);
    loser.save('enrollment', { ...conflict.local.payload, classId: unlimited.entityId }, conflict.entityId);
    loser.store.resolveConflict(conflict.operationId, 'local');
    assert.equal((await loser.account.sync()).state, 'synced'); await winner.account.sync();
  });

  await t.test('two devices cannot create two active enrollments for the same student and year', async () => {
    const learner = a.save('student', studentPayload('SCH-006')); await a.account.sync(); await b.account.sync();
    a.save('enrollment', enroll(learner, unlimited)); b.save('enrollment', enroll(learner, unlimited));
    await a.account.sync(); assert.equal((await b.account.sync()).state, 'conflicts');
    const conflict = b.store.listConflicts()[0];
    assert.equal(conflict.reason, 'ACTIVE_ENROLLMENT_EXISTS');
    b.store.resolveConflict(conflict.operationId, 'remote');
    assert.equal((await b.account.sync()).state, 'synced');
    const profile = b.store.getStudentProfile(learner.entityId);
    assert.equal(profile.enrollments.length, 1);
  });

  await t.test('withdrawal and transfer preserve enrollment history while invalid archives are refused', async () => {
    const before = b.store.getSyncState().pending;
    assert.throws(() => b.save('student', { ...student.payload, active: false }, student.entityId), /ACTIVE_ENROLLMENTS_EXIST/);
    assert.equal(b.store.getSyncState().pending, before);
    b.save('enrollment', { ...admission.payload, classId: unlimited.entityId }, admission.entityId);
    assert.equal((await b.account.sync()).state, 'synced');
    b.save('enrollment', { ...admission.payload, classId: unlimited.entityId, status: 'withdrawn', endedOn: '2027-04-01' }, admission.entityId);
    b.save('student', { ...student.payload, active: false }, student.entityId);
    assert.equal((await b.account.sync()).state, 'synced'); await a.account.sync();
    const profile = a.store.getStudentProfile(student.entityId);
    assert.equal(profile.student.payload.active, false);
    assert.equal(profile.enrollments[0].enrollment.payload.status, 'withdrawn');
    assert.equal(profile.enrollments[0].enrollment.entityId, admission.entityId);
  });

  await t.test('domain writes roll back if their outbox entry fails', async () => {
    const raw = new DatabaseSync(b.filename);
    const before = b.store.listSchoolRecords('guardian').length;
    const pending = b.store.getSyncState().pending;
    try {
      raw.exec("CREATE TRIGGER fail_domain_outbox BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'outbox failure'); END");
      assert.throws(() => b.save('guardian', { name: 'Rollback guardian', phone: '+254711111111', email: null, active: true }), /outbox failure/);
      assert.equal(b.store.listSchoolRecords('guardian').length, before);
      assert.equal(b.store.getSyncState().pending, pending);
      raw.exec('DROP TRIGGER fail_domain_outbox');
    } finally { raw.close(); }
  });

  await t.test('server rejects missing/cross-school references, forbidden writes and physical domain deletion', async () => {
    const transport = createHttpTransport(b.vault.read());
    const change = { operationId: randomUUID(), schoolId: school.schoolId, deviceId: b.store.getIdentity().deviceId,
      entityType: 'studentGuardian', entityId: randomUUID(), operation: 'upsert', baseVersion: 0, localRevision: 1,
      payload: { studentId: student.entityId, guardianId: randomUUID(), relationship: 'Parent', active: false } };
    const missing = await transport.request(`/v1/schools/${school.schoolId}/sync/push`, { method: 'POST', body: { protocolVersion: 1, change } });
    assert.equal(missing.outcome, 'rejected'); assert.equal(missing.reason, 'REFERENCE_NOT_FOUND');
    const other = await service.provision({ schoolName: 'Other School', email: 'other@school.example.test', name: 'Other Owner', password });
    const otherSession = await service.login({ email: 'other@school.example.test', password });
    const otherDeviceId = randomUUID();
    const otherDevice = await service.registerDevice(otherSession.accessToken, other.schoolId, { deviceId: otherDeviceId, name: 'Other laptop' });
    const guardianId = randomUUID();
    await service.syncPush(otherSession.accessToken, other.schoolId, otherDeviceId, otherDevice.deviceToken, { protocolVersion: 1,
      change: { ...change, schoolId: other.schoolId, deviceId: otherDeviceId, operationId: randomUUID(), entityType: 'guardian', entityId: guardianId,
        payload: { name: 'Other school guardian', phone: '+254722222222', email: null, active: true } } });
    const crossSchool = await transport.request(`/v1/schools/${school.schoolId}/sync/push`, { method: 'POST', body: { protocolVersion: 1,
      change: { ...change, operationId: randomUUID(), entityId: randomUUID(), payload: { ...change.payload, guardianId } } } });
    assert.equal(crossSchool.reason, 'REFERENCE_NOT_FOUND');
    await assert.rejects(() => transport.request(`/v1/schools/${school.schoolId}/sync/push`, { method: 'POST',
      body: { protocolVersion: 1, change: { ...change, operationId: randomUUID(), entityType: 'academicYear', payload: year.payload } } }), (error) => error.status === 403);
    await assert.rejects(() => transport.request(`/v1/schools/${school.schoolId}/sync/push`, { method: 'POST',
      body: { protocolVersion: 1, change: { ...change, operationId: randomUUID(), entityType: 'student', operation: 'delete', payload: null } } }), (error) => error.status === 400);
  });

  await t.test('background grant renewal preserves concurrent PIN failure counters', async () => {
    const saved = b.vault.read();
    saved.offlineGrant = offlineSigner.issue(saved, Date.now() - 7_200_000);
    b.vault.write(saved); b.reopen();
    let release;
    let entered;
    const gate = new Promise((resolve) => { release = resolve; });
    const started = new Promise((resolve) => { entered = resolve; });
    b.beforeFetch = async (url) => {
      if (String(url).endsWith('/offline-grant')) { entered(); await gate; }
    };
    const attempt = b.account.sync();
    try {
      await started;
      await assert.rejects(() => b.account.unlockOffline('000000'), /INVALID_PIN/);
      assert.equal(b.vault.read().pinFailures, 1);
      release();
      assert.equal((await attempt).state, 'synced');
      assert.equal(b.vault.read().pinFailures, 1);
      await b.account.unlockOffline('583941');
    } finally { release(); b.beforeFetch = undefined; }
  });

  await t.test('online permission changes replace cached grants and observed revocation blocks offline unlock', async () => {
    await service.changeMember(a.vault.read().accessToken, school.schoolId, staff.userId, { role: 'viewer' });
    assert.equal((await b.account.sync()).state, 'synced');
    assert.equal(b.account.getStatus().localAccess.role, 'viewer');
    assert.throws(() => b.save('student', studentPayload('SCH-007')), /LOCAL_ROLE_FORBIDDEN/);
    b.account.authorize('read');
    await service.changeMember(a.vault.read().accessToken, school.schoolId, staff.userId, { active: false });
    assert.equal((await b.account.sync()).state, 'auth-required');
    b.online = false; b.reopen();
    await assert.rejects(() => b.account.unlockOffline('583941'), /ACCESS_REVOKED/);
    assert.ok(b.store.listSchoolRecords('student').length > 0);
  });

  await t.test('school audit records contain actors and record metadata without student or guardian payloads', async () => {
    const events = await service.listAudit(a.vault.read().accessToken, school.schoolId);
    const studentEvent = events.find((event) => event.event === 'sync.applied' && event.details.entityType === 'student');
    assert.equal(studentEvent.actorId, staff.userId);
    const audit = JSON.stringify(events);
    for (const value of ['Amina', '+254700000000', '2018-02-28', password]) assert.equal(audit.includes(value), false);
  });
});

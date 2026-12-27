import test from 'node:test';
import assert from 'node:assert/strict';
import { postgresFixture } from './postgres-fixture.js';
import { migrate, transaction } from '../src/database.js';
import { createService } from '../src/service.js';

// Tables deliberately outside row-level security. Adding a tenant table here needs a security review.
const unrestricted = ['account_outbox', 'memberships'];

test('row-level security isolates institutions even when a query omits school_id', { timeout: 180_000 }, async (t) => {
  const { pool } = await postgresFixture(t);
  await migrate(pool);
  const service = createService(pool);
  const password = 'Scholar Tenant Isolation Test!';
  const a = await service.provision({ schoolName: 'Alpha School', email: 'alpha@isolation.example.test', name: 'Alpha Owner', password });
  const b = await service.provision({ schoolName: 'Beta School', email: 'beta@isolation.example.test', name: 'Beta Owner', password });
  const alpha = await service.login({ email: 'alpha@isolation.example.test', password });

  await t.test('every school_id table enforces a tenant policy or is closed to tenants', async () => {
    const { rows } = await pool.query(`SELECT c.relname AS table, c.relrowsecurity AS rls,
      EXISTS(SELECT 1 FROM pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname AND p.policyname='tenant_isolation') AS policy,
      has_table_privilege('scholar_tenant', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS reachable
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind='r' AND EXISTS(SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='school_id' AND NOT a.attisdropped)
      ORDER BY c.relname`);
    assert.ok(rows.length > 40);
    // Platform-only tables may instead revoke every privilege from scholar_tenant.
    const missing = rows.filter((r) => !unrestricted.includes(r.table) && r.reachable && !(r.rls && r.policy)).map((r) => r.table);
    assert.deepEqual(missing, [], `Tenant tables without row-level security: ${missing.join(', ')}`);
  });

  const asTenant = (schoolId, work) => transaction(pool, async (c) => {
    if (schoolId) await c.query("SELECT set_config('app.school_id',$1,true)", [schoolId]);
    await c.query('SET LOCAL ROLE scholar_tenant');
    return work(c);
  });

  await t.test('unscoped reads only return the current institution', async () => {
    await asTenant(a.schoolId, async (c) => {
      for (const table of ['sync_records', 'sync_heads', 'audit_events']) {
        const { rows } = await c.query(`SELECT DISTINCT school_id FROM ${table}`);
        assert.deepEqual(rows.map((r) => r.school_id), [a.schoolId], table);
      }
      assert.deepEqual((await c.query('SELECT id FROM schools')).rows.map((r) => r.id), [a.schoolId]);
      assert.equal((await c.query('SELECT 1 FROM sync_records WHERE school_id=$1', [b.schoolId])).rowCount, 0);
    });
  });

  await t.test('writes and updates cannot reach another institution', async () => {
    await assert.rejects(asTenant(a.schoolId, (c) => c.query(
      "INSERT INTO audit_events(school_id,event) VALUES($1,'cross-tenant-write')", [b.schoolId])), { code: '42501' });
    const updated = await asTenant(a.schoolId, (c) => c.query(
      "UPDATE sync_records SET payload=payload WHERE school_id=$1", [b.schoolId]));
    assert.equal(updated.rowCount, 0);
  });

  await t.test('a tenant transaction without a school sees nothing', async () => {
    await asTenant(null, async (c) => {
      assert.equal((await c.query('SELECT 1 FROM sync_records')).rowCount, 0);
      assert.equal((await c.query('SELECT 1 FROM schools')).rowCount, 0);
    });
  });

  await t.test('the service layer still serves its own institution and rejects others', async () => {
    assert.equal((await service.getSchool(alpha.accessToken, a.schoolId)).name, 'Alpha School');
    await assert.rejects(service.getSchool(alpha.accessToken, b.schoolId), { status: 403 });
    assert.ok((await service.listAudit(alpha.accessToken, a.schoolId)).every((e) => e.event));
  });
});

import pg from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

export function createPool(connectionString) {
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const pool = new pg.Pool({ connectionString, max: 10, connectionTimeoutMillis: 5000,
    idleTimeoutMillis: 30_000, statement_timeout: 15_000, application_name: 'scholar-server' });
  pool.on('error', () => console.error('PostgreSQL idle connection failed'));
  return pool;
}

export async function transaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export async function loadMigrations() {
  const directory = new URL('../migrations/', import.meta.url);
  const names = (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort();
  return Promise.all(names.map(async (name, index) => {
    if (!/^\d{3}-[a-z0-9-]+\.sql$/.test(name) || Number(name.slice(0, 3)) !== index + 1) {
      throw new Error('Migrations must be contiguous numbered SQL files');
    }
    return { version: index + 1, name, sql: await readFile(new URL(name, directory), 'utf8') };
  }));
}

export async function migrate(pool, migrations = undefined) {
  migrations ??= await loadMigrations();
  if (migrations.some((item, index) => item.version !== index + 1)) throw new Error('Noncontiguous migrations');
  await transaction(pool, async (client) => {
    // Serializes concurrent migration processes, including first startup.
    await client.query('SELECT pg_advisory_xact_lock(739124, 1)');
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )`);
    const { rows } = await client.query('SELECT * FROM schema_migrations ORDER BY version');
    if (rows.length > migrations.length) throw new Error('Database is newer than this application');
    for (const [index, row] of rows.entries()) {
      const migration = migrations[index];
      if (row.version !== migration.version || row.name !== migration.name || row.checksum !== checksum(migration.sql)) {
        throw new Error('Applied migration mismatch');
      }
    }
    for (const migration of migrations.slice(rows.length)) {
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations(version, name, checksum) VALUES ($1, $2, $3)',
        [migration.version, migration.name, checksum(migration.sql)]);
    }
  });
}

function checksum(sql) { return createHash('sha256').update(sql).digest('hex'); }

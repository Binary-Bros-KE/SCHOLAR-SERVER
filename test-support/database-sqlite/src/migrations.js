import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

export function loadMigrations() {
  const directory = new URL('../migrations/', import.meta.url);
  return readdirSync(directory)
    .filter((name) => name.endsWith('.sql'))
    .sort()
    .map((name) => {
      if (!/^\d{3}-[a-z0-9-]+\.sql$/.test(name)) throw new Error(`Invalid migration filename: ${name}`);
      return { version: Number(name.slice(0, 3)), name, sql: readFileSync(new URL(name, directory), 'utf8') };
    });
}

/** Entire upgrade is atomic. Never modify an already applied migration. */
export function applyMigrations(db, migrations = loadMigrations()) {
  for (const [index, migration] of migrations.entries()) {
    if (migration.version !== index + 1) throw new Error('Migrations must be contiguous from version 1');
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL
    ) STRICT`);
    const applied = db.prepare('SELECT * FROM schema_migrations ORDER BY version').all();
    if (applied.length > migrations.length) throw new Error('Database is newer than this application');
    for (const [index, row] of applied.entries()) {
      const migration = migrations[index];
      const checksum = createHash('sha256').update(migration.sql).digest('hex');
      if (row.version !== migration.version || row.name !== migration.name || row.checksum !== checksum) {
        throw new Error('Applied migration mismatch; database upgrade refused');
      }
    }
    for (const migration of migrations.slice(applied.length)) {
      db.exec(migration.sql);
      db.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?, ?)').run(
        migration.version, migration.name, createHash('sha256').update(migration.sql).digest('hex'), new Date().toISOString(),
      );
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

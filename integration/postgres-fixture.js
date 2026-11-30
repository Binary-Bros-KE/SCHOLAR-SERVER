import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, dirname, basename } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import EmbeddedPostgres from 'embedded-postgres';
import { createPool } from '../src/database.js';

export async function postgresFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'scholar-sync-test-'));
  const socket = createServer();
  await new Promise((resolve) => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise((resolve) => socket.close(resolve));
  const password = randomBytes(24).toString('hex');
  const logs = [];
  const postgres = new EmbeddedPostgres({ databaseDir: join(directory, 'postgres'), port,
    user: 'scholar_test', password, authMethod: 'scram-sha-256', persistent: true, autoRehydrateSymlinks: true,
    initdbFlags: ['--encoding=UTF8', '--locale=C'], postgresFlags: ['-h', '127.0.0.1'],
    onLog: (line) => { logs.push(String(line)); if (logs.length > 20) logs.shift(); }, onError: (line) => logs.push(String(line)) });
  let pool;
  const cleanup = [];
  t.after(async () => {
    for (const close of cleanup.reverse()) await close();
    await pool?.end();
    await postgres.stop();
    if (dirname(resolve(directory)) !== resolve(tmpdir()) || !basename(directory).startsWith('scholar-sync-test-')) throw new Error('Unsafe test cleanup path');
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });
  try { await postgres.initialise(); await postgres.start(); }
  catch (error) { throw new Error(`Test PostgreSQL startup failed: ${error}\n${logs.join('\n')}`); }
  pool = createPool(`postgresql://scholar_test:${password}@127.0.0.1:${port}/postgres`);
  return { pool, directory, cleanup };
}

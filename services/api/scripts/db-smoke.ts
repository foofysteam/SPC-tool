import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { buildApp } from '../src/app';
import { ensureBootstrapAdmin } from '../src/bootstrap';
import { loadConfig } from '../src/config';
import { createDb, schema } from '../src/db';
import { getActiveKb } from '../src/kb/service';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const [mode, ...rest] = process.argv.slice(2);
const prefix = mode === '--from-foundation' ? 1 : mode === '--from-image' ? 2 : 0;
assert(!rest.length && (mode === undefined || prefix), 'Use --from-foundation or --from-image');

const migrationsFolder = fileURLToPath(new URL('../drizzle', import.meta.url));
const journalPath = path.join(migrationsFolder, 'meta', '_journal.json');
const expectedHistory = readMigrationFiles({ migrationsFolder }).map((entry) => ({
  hash: entry.hash,
  created_at: String(entry.folderMillis),
}));
const pool = new pg.Pool({ connectionString: url });
const bootstrap = (db: Awaited<ReturnType<typeof createDb>>['db']) =>
  ensureBootstrapAdmin(db, 'smoke-admin@example.test', 'smoke-test-password-1');

async function assertHistory(expected: typeof expectedHistory) {
  const { rows } = await pool.query(
    'SELECT hash, created_at::text FROM drizzle.__drizzle_migrations ORDER BY id',
  );
  assert.deepEqual(rows, expected);
}

try {
  let imageKb: Awaited<ReturnType<typeof getActiveKb>> | undefined;
  if (prefix) {
    const { rows } = await pool.query(
      "SELECT tablename FROM pg_tables WHERE schemaname IN ('public', 'drizzle')",
    );
    assert.equal(rows.length, 0, 'Use a separate empty database for each upgrade smoke run');
    const prefixDir = await mkdtemp(path.join(tmpdir(), 'spc-migration-prefix-'));
    try {
      const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
        entries: { tag: string }[];
      };
      journal.entries = journal.entries.slice(0, prefix);
      await mkdir(path.join(prefixDir, 'meta'));
      await writeFile(path.join(prefixDir, 'meta', '_journal.json'), JSON.stringify(journal));
      for (const { tag } of journal.entries) {
        await copyFile(
          path.join(migrationsFolder, `${tag}.sql`),
          path.join(prefixDir, `${tag}.sql`),
        );
      }
      const previousDb = drizzle(pool, { schema });
      await migrate(previousDb, { migrationsFolder: prefixDir });
      await assertHistory(expectedHistory.slice(0, prefix));
      assert.equal((await bootstrap(previousDb)).created, true);
      if (prefix === 2) imageKb = await getActiveKb(previousDb);
    } finally {
      await rm(prefixDir, { recursive: true, force: true });
    }
  }

  const first = await createDb({ databaseUrl: url });
  try {
    await assertHistory(expectedHistory);
    const { rows } = await pool.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
    );
    const tables = new Set(rows.map(({ tablename }) => tablename));
    for (const table of [
      'assets',
      'concepts',
      'kb_snapshots',
      'cad_sessions',
      'cad_exports',
      'render_jobs',
    ]) {
      assert(tables.has(table), `Missing migrated table ${table}`);
    }
    if (imageKb) assert.deepEqual(await getActiveKb(first.db), imageKb);
    const admin = await bootstrap(first.db);
    if (prefix) assert.equal(admin.created, false, 'Foundation bootstrap admin was not retained');

    const app = await buildApp({ db: first.db, config: loadConfig({ NODE_ENV: 'test' }) });
    try {
      assert.equal((await app.inject('/health')).statusCode, 200);
    } finally {
      await app.close();
    }
  } finally {
    await first.close();
  }

  const rerun = await createDb({ databaseUrl: url });
  try {
    await assertHistory(expectedHistory);
    assert.equal((await bootstrap(rerun.db)).created, false);
  } finally {
    await rerun.close();
  }
  console.log(
    `${mode ?? 'fresh'}: ${expectedHistory.length} migrations applied; API boot and rerun passed`,
  );
} finally {
  await pool.end();
}

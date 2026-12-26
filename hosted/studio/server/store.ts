import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { designSchema, sample, type Design, type Snapshot } from '../studio/model';

const cache = globalThis as typeof globalThis & {
  studioPool?: pg.Pool;
  studioLocal?: Promise<PGlite>;
};

async function localDb() {
  const db = new PGlite(
    process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'test'
      ? undefined
      : '.pglite',
  );
  await db.exec('create table if not exists schema_migrations (name text primary key)');
  const { rows } = await db.query<{ name: string }>('select name from schema_migrations');
  for (const file of (await readdir('migrations')).sort()) {
    if (!file.endsWith('.sql') || rows.some((row) => row.name === file)) continue;
    const sql = await readFile(`migrations/${file}`, 'utf8');
    await db.transaction(async (tx) => {
      await tx.exec(sql);
      await tx.query('insert into schema_migrations (name) values ($1)', [file]);
    });
  }
  return db;
}

type RecordRow = { revision: number; design: unknown };
async function query(sql: string, params: unknown[]) {
  if (process.env.DATABASE_URL) {
    cache.studioPool ??= new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
    return (await cache.studioPool.query<RecordRow>(sql, params)).rows[0];
  }
  if (process.env.CURSOR_APP_ID || process.env.VERCEL) throw new Error('Storage unavailable');
  cache.studioLocal ??= localDb().catch((err) => {
    cache.studioLocal = undefined;
    throw err;
  });
  return (await (await cache.studioLocal).query<RecordRow>(sql, params)).rows[0];
}

// Scope is a stale-tab guard, never authorization. The owner always comes from verified identity.
export function ownerKey({ stage, teamId, sub }: { stage: string; teamId: number; sub: string }) {
  return JSON.stringify([stage, teamId, sub]);
}
export function scopeFor(owner: string) {
  return createHash('sha256').update(owner).digest('hex');
}

export async function load(owner: string): Promise<Snapshot> {
  const row = await query('select revision, design from studio_designs where owner_key = $1', [
    owner,
  ]);
  return {
    scope: scopeFor(owner),
    revision: row?.revision ?? 0,
    design: row ? designSchema.parse(row.design) : sample,
  };
}

export async function save(
  owner: string,
  revision: number,
  design: Design,
): Promise<Snapshot | null> {
  const values = [owner, JSON.stringify(design)];
  const row =
    revision === 0
      ? await query(
          'insert into studio_designs (owner_key,revision,design) values ($1,1,$2) on conflict do nothing returning revision, design',
          values,
        )
      : await query(
          'update studio_designs set revision=revision+1, design=$2 where owner_key=$1 and revision=$3 returning revision, design',
          [...values, revision],
        );
  return row
    ? { scope: scopeFor(owner), revision: row.revision, design: designSchema.parse(row.design) }
    : null;
}

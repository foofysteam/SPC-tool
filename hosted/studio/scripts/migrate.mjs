import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

if (process.env.DATABASE_URL) {
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL,
  });
  await client.connect();
  try {
    await client.query("set lock_timeout = '60s'");
    await client.query('select pg_advisory_lock(7272741)');
    await client.query('create table if not exists schema_migrations (name text primary key)');
    const { rows } = await client.query('select name from schema_migrations');
    for (const file of (await readdir('migrations')).sort()) {
      if (!file.endsWith('.sql') || rows.some((row) => row.name === file)) continue;
      await client.query('begin');
      try {
        await client.query(await readFile(`migrations/${file}`, 'utf8'));
        await client.query('insert into schema_migrations (name) values ($1)', [file]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw error;
      }
    }
  } finally {
    await client.end();
  }
}

import { ensureBootstrapAdmin } from '../src/bootstrap';
import { createDb } from '../src/db';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const { db, close } = await createDb({ databaseUrl: url });
const first = await ensureBootstrapAdmin(db, 'smoke-admin@example.test', 'smoke-test-password-1');
const second = await ensureBootstrapAdmin(db, 'smoke-admin@example.test', 'smoke-test-password-1');
console.log(
  `migrations applied; admin created=${first.created}, idempotent re-run created=${second.created}`,
);
await close();
if (second.created) process.exit(1);

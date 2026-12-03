import { loadConfig } from './config';
import { createDb } from './db';
import { ensureBootstrapAdmin } from './bootstrap';

const config = loadConfig();
const email = process.env.BOOTSTRAP_ADMIN_EMAIL;
if (!email) {
  console.error('Set BOOTSTRAP_ADMIN_EMAIL (and optionally BOOTSTRAP_ADMIN_PASSWORD).');
  process.exit(1);
}
const { db, close } = await createDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });
const result = await ensureBootstrapAdmin(db, email, process.env.BOOTSTRAP_ADMIN_PASSWORD);
if (!result.created) {
  console.log(`Admin ${email} already exists; nothing changed.`);
} else if (result.generatedPassword) {
  console.log(
    `Created admin ${email}\nTemporary password (shown once): ${result.generatedPassword}`,
  );
} else {
  console.log(
    `Created admin ${email} with the supplied password (must be changed at first login).`,
  );
}
await close();

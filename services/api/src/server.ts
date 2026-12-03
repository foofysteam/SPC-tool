import { buildApp } from './app';
import { loadConfig } from './config';
import { createDb } from './db';

const config = loadConfig();
const { db, close } = await createDb({ databaseUrl: config.databaseUrl, dataDir: config.dataDir });
const app = await buildApp({ db, config });

const shutdown = async () => {
  await app.close();
  await close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

await app.listen({ port: config.port, host: config.host });
if (!process.env.JWT_SECRET) {
  app.log.warn(
    'JWT_SECRET not set: using an ephemeral dev secret (access tokens reset on restart)',
  );
}

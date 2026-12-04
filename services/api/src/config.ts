import { randomBytes } from 'node:crypto';

const DEFAULT_CORS_ORIGINS = 'http://localhost:1420,tauri://localhost,http://tauri.localhost';

export interface Config {
  env: 'development' | 'test' | 'production';
  port: number;
  host: string;
  databaseUrl: string | null;
  dataDir: string;
  storageDir: string;
  computeUrl: string;
  jwtSecret: string;
  corsOrigins: string[];
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  maxFailedLogins: number;
  lockoutSeconds: number;
  modelKeys: { gemini?: string; openai?: string; anthropic?: string };
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): Config {
  const env = (source.NODE_ENV as Config['env'] | undefined) ?? 'development';
  let jwtSecret = source.JWT_SECRET?.trim() ?? '';
  if (!jwtSecret) {
    if (env === 'production') throw new Error('JWT_SECRET is required in production');
    jwtSecret = randomBytes(48).toString('base64url');
  }
  if (env === 'production' && jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters');
  }
  return {
    env,
    port: Number(source.PORT ?? 4000),
    host: source.HOST ?? '127.0.0.1',
    databaseUrl: source.DATABASE_URL?.trim() || null,
    dataDir: source.DATA_DIR ?? '.data/pglite',
    storageDir: source.STORAGE_DIR ?? '.data/storage',
    computeUrl: (source.COMPUTE_URL?.trim() || 'http://127.0.0.1:4100').replace(/\/+$/, ''),
    jwtSecret,
    corsOrigins: (source.CORS_ORIGINS ?? DEFAULT_CORS_ORIGINS)
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    accessTokenTtlSeconds: 15 * 60,
    refreshTokenTtlSeconds: 30 * 24 * 60 * 60,
    maxFailedLogins: 5,
    lockoutSeconds: 15 * 60,
    modelKeys: {
      gemini: source.GEMINI_API_KEY || undefined,
      openai: source.OPENAI_API_KEY || undefined,
      anthropic: source.ANTHROPIC_API_KEY || undefined,
    },
  };
}

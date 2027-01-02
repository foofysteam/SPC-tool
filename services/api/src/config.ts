import { randomBytes } from 'node:crypto';
import path from 'node:path';

const DEFAULT_CORS_ORIGINS = 'http://localhost:1420,tauri://localhost,http://tauri.localhost';

export interface S3StorageConfig {
  bucket: string;
  region: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface ModelConfig {
  gemini?: string;
  openai?: string;
  anthropic?: string;
  geminiTextModel: string;
  geminiImageModel: string;
  openaiTextModel: string;
  openaiImageModel: string;
  anthropicTextModel: string;
}

export interface Config {
  env: 'development' | 'test' | 'production';
  port: number;
  host: string;
  publicApiUrl: string;
  databaseUrl: string | null;
  dataDir: string;
  computeUrl: string;
  jwtSecret: string;
  storageSigningSecret: string;
  storageDriver: 'local' | 's3';
  storageDir: string;
  s3: S3StorageConfig | null;
  corsOrigins: string[];
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  maxFailedLogins: number;
  lockoutSeconds: number;
  computeWorkerUrl: string | null;
  pythonBin: string;
  modelKeys: ModelConfig;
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

  const port = Number(source.PORT ?? 4000);
  const host = source.HOST ?? '127.0.0.1';
  const dataDir = source.DATA_DIR ?? '.data/pglite';
  const computeWorkerUrl = source.COMPUTE_WORKER_URL?.trim().replace(/\/+$/, '') || null;
  const storageSigningSecret = source.STORAGE_SIGNING_SECRET?.trim() || jwtSecret;

  const s3Bucket = source.S3_BUCKET?.trim();
  const s3Endpoint = source.S3_ENDPOINT?.trim();
  const s3AccessKeyId = source.S3_ACCESS_KEY_ID?.trim();
  const s3SecretAccessKey = source.S3_SECRET_ACCESS_KEY?.trim();
  const hasS3 = Boolean(s3Bucket && s3Endpoint && s3AccessKeyId && s3SecretAccessKey);
  const storageDriver: 'local' | 's3' =
    source.STORAGE_DRIVER === 's3' || (source.STORAGE_DRIVER !== 'local' && hasS3) ? 's3' : 'local';
  if (storageDriver === 's3' && !hasS3) {
    throw new Error(
      'STORAGE_DRIVER=s3 requires S3_BUCKET, S3_ENDPOINT, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY',
    );
  }

  return {
    env,
    port,
    host,
    publicApiUrl: (source.PUBLIC_API_URL?.trim() || `http://${host}:${port}`).replace(/\/+$/, ''),
    databaseUrl: source.DATABASE_URL?.trim() || null,
    dataDir,
    computeUrl:
      source.CAD_COMPUTE_URL?.trim().replace(/\/+$/, '') ||
      source.COMPUTE_URL?.trim().replace(/\/+$/, '') ||
      computeWorkerUrl ||
      'http://127.0.0.1:8100',
    jwtSecret,
    storageSigningSecret,
    storageDriver,
    storageDir:
      source.STORAGE_DIR?.trim() ||
      (env === 'test' ? ':memory:' : path.join(dataDir, 'private-assets')),
    s3: hasS3
      ? {
          bucket: s3Bucket!,
          region: source.S3_REGION?.trim() || 'auto',
          endpoint: s3Endpoint!.replace(/\/+$/, ''),
          accessKeyId: s3AccessKeyId!,
          secretAccessKey: s3SecretAccessKey!,
        }
      : null,
    corsOrigins: (source.CORS_ORIGINS ?? DEFAULT_CORS_ORIGINS)
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    accessTokenTtlSeconds: 15 * 60,
    refreshTokenTtlSeconds: 30 * 24 * 60 * 60,
    maxFailedLogins: 5,
    lockoutSeconds: 15 * 60,
    computeWorkerUrl,
    pythonBin: source.PYTHON_BIN?.trim() || 'python3',
    modelKeys: {
      gemini: source.GEMINI_API_KEY?.trim() || undefined,
      openai: source.OPENAI_API_KEY?.trim() || undefined,
      anthropic: source.ANTHROPIC_API_KEY?.trim() || undefined,
      geminiTextModel: source.GEMINI_MODEL?.trim() || 'gemini-2.5-flash',
      geminiImageModel: source.GEMINI_IMAGE_MODEL?.trim() || 'gemini-2.5-flash-image',
      openaiTextModel: source.OPENAI_MODEL?.trim() || 'gpt-6.2-astra',
      openaiImageModel: source.OPENAI_IMAGE_MODEL?.trim() || 'gpt-image-1',
      anthropicTextModel: source.ANTHROPIC_MODEL?.trim() || 'claude-opus-5.5',
    },
  };
}

import type { Config } from '../config';
import { LocalPrivateStorageDriver } from './local-storage';
import { S3StorageDriver } from './s3-storage';
import type { StorageDriver } from './types';

export * from './types';
export * from './local-storage';
export * from './s3-storage';

export function createStorageDriver(config: Config): StorageDriver {
  if (config.storageDriver === 's3' && config.s3) {
    return new S3StorageDriver(config.s3);
  }
  return new LocalPrivateStorageDriver(
    config.storageDir,
    config.storageSigningSecret,
    config.publicApiUrl,
  );
}

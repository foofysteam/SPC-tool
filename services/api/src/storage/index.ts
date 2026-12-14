import type { Config } from '../config';
import { notFound } from '../errors';
import { LocalPrivateStorageDriver } from './local-storage';
import { S3StorageDriver } from './s3-storage';
import type { StorageDriver } from './types';

export * from './types';
export * from './local-storage';
export * from './s3-storage';

export interface StudioStorage extends StorageDriver {
  put(key: string, data: Buffer): Promise<void>;
  get(key: string): Promise<Buffer>;
}

/** Adapt binary CAD artifacts to the same private storage driver used for image assets. */
export function withArtifactStorage(driver: StorageDriver): StudioStorage {
  return {
    kind: driver.kind,
    putObject: driver.putObject.bind(driver),
    getObject: driver.getObject.bind(driver),
    headObject: driver.headObject.bind(driver),
    deleteObject: driver.deleteObject.bind(driver),
    createSignedDownloadUrl: driver.createSignedDownloadUrl.bind(driver),
    createSignedUploadUrl: driver.createSignedUploadUrl.bind(driver),
    verifySignedToken: driver.verifySignedToken?.bind(driver),
    async put(key, data) {
      await driver.putObject(key, data, 'application/octet-stream');
    },
    async get(key) {
      const data = await driver.getObject(key);
      if (data === null) throw notFound('CAD artifact not found');
      return data;
    },
  };
}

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

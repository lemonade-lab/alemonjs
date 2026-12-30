export * from './db/redis';
export * from './db/sql/connect';
export * from './db/sql/pub';
export { createFileStore, type FileStore } from './files';
export {
  BucketError,
  type BucketPutOptions,
  createPersistentBucketStore,
  createTemporaryBucketStore,
  type BucketStore,
  type BucketConfig,
  type BucketS3Config
} from './bucket.js';

export type { StoreOptions } from './config';
import { closeAllRedis, closeRedis } from './db/redis';
import { closeAllSequelize, closeSequelize } from './db/sql/connect';
import { shutdown, allInstances } from './db/registry';

export function closeInstance(name?: string) {
  return shutdown(name, () => [closeRedis(name), closeSequelize(name)]);
}

export function closeAllInstances() {
  return shutdown(allInstances, () => [closeAllRedis(), closeAllSequelize()]);
}

function cleanup() {
  void closeAllInstances().catch(() => logger.error('数据库连接关闭失败'));
}
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

export { createKVStore, createCacheStore, type KVStore, type CacheStore, type KVWriteOptions, type KVOptions } from './db/kv/store.js';
export { KVStoreError } from './db/kv/backend.js';
import { closeSQLiteStores, closeAllSQLiteStores } from './db/kv/sqlite.js';
export {
  getIoRedis,
  waitForRedis,
  getRedisStatus,
  closeRedis,
  closeAllRedis,
  checkRedisHealth,
  manualSave,
  RedisStoreError,
  type RedisConfig
} from './db/redis';
export { createRedisStore, type RedisStore } from './db/redis-store.js';
export * from './db/sql/connect';
export * from './db/sql/pub';
export { createFileStore, type FileStore } from './files';
export type { FileEntry } from './file-tree.js';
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
  return shutdown(name, () => [closeRedis(name), closeSequelize(name), closeSQLiteStores(name)]);
}

export function closeAllInstances() {
  return shutdown(allInstances, () => [closeAllRedis(), closeAllSequelize(), closeAllSQLiteStores()]);
}

function cleanup() {
  void closeAllInstances().catch(() => logger.error('数据库连接关闭失败'));
}
process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

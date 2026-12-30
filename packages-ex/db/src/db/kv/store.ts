import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { defaultStoreSection, isBlock, storeBinding, type StoreOptions } from '../../config.js';
import { pluginNamespace } from '../../files.js';
import { validKey } from '../redis-store.js';
import { KVStoreError, type Kind, type Mutation } from './backend.js';
import { redisBackend } from './redis.js';
import { bindBackend } from './queue.js';
import { sqliteBackend } from './sqlite.js';

export type KVOptions = { ttl?: number };
export type KVWriteOptions = KVOptions & { nx?: boolean; xx?: boolean; ifMatch?: string; ifNoneMatch?: '*' };

const changing = new AsyncLocalStorage<{ active: boolean }>();

function seconds(value: number) {
  if (!Number.isSafeInteger(value) || value < 1 || value > 2147483647) throw new RangeError('TTL 必须为 1 到 2147483647 的整数秒');
  return value;
}
// Snapshot before JSON.stringify can run toJSON or silently omit properties.
function snapshot(value: unknown, ancestors: Set<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
  if (typeof value !== 'object' || ancestors.has(value)) throw new KVStoreError('INVALID_DATA');
  const array = Array.isArray(value);
  const proto = Object.getPrototypeOf(value);
  if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) throw new KVStoreError('INVALID_DATA');
  const keys = Reflect.ownKeys(value);
  if (array && keys.length !== value.length + 1) throw new KVStoreError('INVALID_DATA');
  const copy = array ? [] : Object.create(null);
  ancestors.add(value);
  for (const key of keys) {
    if (array && key === 'length') continue;
    const property = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !property?.enumerable || !('value' in property)) throw new KVStoreError('INVALID_DATA');
    if (array && (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= value.length)) throw new KVStoreError('INVALID_DATA');
    copy[key] = snapshot(property.value, ancestors);
  }
  ancestors.delete(value);
  return copy;
}
function encode(value: unknown) {
  try {
    return JSON.stringify(snapshot(value, new Set()));
  } catch {
    throw new KVStoreError('INVALID_DATA');
  }
}
function decode<T>(data: string): T {
  try {
    return JSON.parse(data);
  } catch {
    throw new KVStoreError('INVALID_DATA');
  }
}
function condition(o: KVWriteOptions): Mutation['condition'] {
  for (const flag of ['nx', 'xx'] as const) if (flag in o && typeof o[flag] !== 'boolean') throw new TypeError('无效的写入条件');
  if ('ifMatch' in o && (typeof o.ifMatch !== 'string' || !o.ifMatch)) throw new TypeError('无效的版本');
  if ('ifNoneMatch' in o && o.ifNoneMatch !== '*') throw new TypeError('无效的写入条件');
  const nx = o.nx || o.ifNoneMatch === '*';
  if ((nx && o.xx) || ((nx || o.xx) && o.ifMatch)) throw new TypeError('写入条件冲突');
  return nx ? 'nx' : o.xx ? 'xx' : o.ifMatch ? 'match' : 'any';
}
function create(kind: Kind, input?: string | StoreOptions) {
  const { name, instance } = storeBinding(input);
  const plugin = pluginNamespace(name, kind === 'kv' ? 'createKVStore' : 'createCacheStore').join('/');
  const id = instance?.key;
  const section = instance ? instance.config[kind] : defaultStoreSection(kind);
  const config = section === undefined ? {} : section;
  if (!isBlock(config)) throw new TypeError(kind + ' 配置无效');
  const driver = config.driver === undefined ? (kind === 'kv' ? 'sqlite' : 'redis') : config.driver;
  if (driver !== 'sqlite' && driver !== 'redis') throw new TypeError(kind + ' driver 无效');
  const defaultTTL = config.ttl === undefined ? (kind === 'cache' ? 300 : 0) : seconds(config.ttl);
  function sqlite() {
    const block = instance ? instance.config.sqlite : defaultStoreSection('sqlite');
    if (config.storage === undefined && block !== undefined && !isBlock(block)) throw new TypeError('SQLite 配置无效');
    const storage = config.storage !== undefined ? config.storage : block?.storage;
    if (storage === undefined && !instance) return sqliteBackend(kind, 'data/alemonjs-kv.sqlite');
    if (typeof storage !== 'string' || !storage.trim() || storage.includes('\0')) throw new TypeError(kind + ' 需要有效的 SQLite storage');
    return sqliteBackend(kind, storage, id);
  }
  const backend = bindBackend(kind, id, driver, defaultTTL, () => (driver === 'redis' ? redisBackend(id) : sqlite()));
  const prefix = 'alemonjs:' + kind + ':' + (id ? '~' + id + ':' : '') + plugin + ':';
  const key = (k: string) => prefix + validKey(k);
  function ttl(options: KVOptions, write = false) {
    if (
      !isBlock(options) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(options)) ||
      Object.keys(options).some(k => k !== 'ttl' && (!write || !['nx', 'xx', 'ifMatch', 'ifNoneMatch'].includes(k)))
    )
      throw new TypeError('无效的写入选项');
    return options.ttl === undefined ? defaultTTL : seconds(options.ttl);
  }
  async function getWithVersion<T = unknown>(k: string): Promise<{ value: T; version: string } | null> {
    const row = await backend.read(key(k));
    return row ? { value: decode<T>(row.data), version: row.version } : null;
  }
  async function set(k: string, value: unknown, options: KVWriteOptions = {}): Promise<boolean> {
    const duration = ttl(options, true);
    const test = condition(options);
    const expected = options.ifMatch;
    return (
      (await backend.mutate(key(k), { op: 'set', data: encode(value), version: randomUUID(), ttl: duration, keepTTL: false, condition: test, expected })) ===
      true
    );
  }
  async function update<T>(k: string, change: (current: T | null) => T | Promise<T>, options: KVOptions = {}): Promise<T> {
    if (changing.getStore()?.active) throw new KVStoreError('REENTRANT_UPDATE');
    const path = key(k);
    const duration = ttl(options);
    const keepTTL = options.ttl === undefined;
    return backend.schedule(path, async () => {
      const row = await backend.read(path);
      const context = { active: true };
      let value: T;
      try {
        value = await changing.run(context, () => change(row ? decode<T>(row.data) : null));
      } finally {
        context.active = false;
      }
      const data = encode(value);
      const ok = await backend.mutate(path, {
        op: 'set',
        data,
        version: randomUUID(),
        ttl: duration,
        keepTTL,
        condition: row ? 'match' : 'nx',
        expected: row?.version
      });
      if (!ok) throw new KVStoreError('VERSION_CONFLICT');
      return decode<T>(data);
    });
  }
  return {
    async get<T = unknown>(k: string): Promise<T | null> {
      const row = await getWithVersion<T>(k);
      return row ? row.value : null;
    },
    getWithVersion,
    async has(k: string) {
      return (await backend.read(key(k))) !== null;
    },
    async delete(k: string) {
      return backend.remove(key(k));
    },
    async ttl(k: string) {
      return backend.ttl(key(k));
    },
    async expire(k: string, duration: number) {
      return backend.expire(key(k), seconds(duration), randomUUID());
    },
    set,
    async setIfAbsent(k: string, value: unknown, options: KVOptions = {}) {
      ttl(options);
      return set(k, value, { ttl: options.ttl, nx: true });
    },
    async increment(k: string, by: number | KVOptions = 1, options?: KVOptions): Promise<number> {
      const delta = typeof by === 'number' ? by : 1;
      if (!Number.isSafeInteger(delta) || (typeof by !== 'number' && options !== undefined)) throw new TypeError('无效的计数增量或参数');
      const duration = ttl(typeof by === 'number' ? (options === undefined ? {} : options) : by);
      const result = await backend.mutate(key(k), {
        op: 'increment',
        data: String(delta),
        ttl: duration,
        version: randomUUID(),
        condition: 'any',
        keepTTL: true
      });
      if (typeof result !== 'number') throw new KVStoreError('INVALID_COUNTER');
      return result;
    },
    update
  };
}
export function createKVStore(input?: string | StoreOptions) {
  return create('kv', input);
}
export function createCacheStore(input?: string | StoreOptions) {
  return create('cache', input);
}
export type KVStore = ReturnType<typeof createKVStore>;
export type CacheStore = ReturnType<typeof createCacheStore>;

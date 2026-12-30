import type { Redis } from 'ioredis';
import { pluginNamespace } from '../files.js';
import { storeBinding, type StoreOptions } from '../config.js';
import { assertReady, getIoRedis, readyClient, RedisStoreError } from './redis.js';

type SetOptions = { ttl?: number; nx?: boolean; xx?: boolean };
type ScanOptions = { prefix?: string; count?: number; cursor?: string };

export function validKey(value: string, empty = false) {
  if (typeof value !== 'string' || (!empty && !value) || value.includes('\0') || /[\uD800-\uDFFF]/u.test(value)) throw new TypeError('无效的 Redis Key');
  return value;
}
function seconds(ttl: number) {
  if (!Number.isSafeInteger(ttl) || ttl < 1) throw new RangeError('Redis TTL 必须为正整数秒');
  return ttl;
}
function literal(value: string) {
  return value.replace(/[\\*?[\]]/g, character => '\\' + character);
}

export function redisExecutor(client: Redis, id?: string) {
  return async function execute<T>(write: boolean, command: (redis: Redis) => Promise<T>): Promise<T> {
    await readyClient(client, id);
    assertReady(client, id);
    try {
      return await command(client);
    } catch (error) {
      if (error instanceof RedisStoreError) throw error;
      if (error instanceof Error && error.name === 'ReplyError') throw new RedisStoreError('COMMAND_FAILED');
      if (write) throw new RedisStoreError('WRITE_UNCERTAIN');
      throw new RedisStoreError(error instanceof Error && error.message === 'Command timed out' ? 'COMMAND_TIMEOUT' : 'UNAVAILABLE');
    }
  };
}

/** Scoped commands share the selected client. Raw client access stays on getIoRedis(). */
export function createRedisStore(input?: string | StoreOptions) {
  const { name, instance } = storeBinding(input);
  const plugin = pluginNamespace(name, 'createRedisStore').join('/');
  const id = instance?.key;
  // "~" cannot start a plugin name, so arbitrary default-store keys cannot
  // collide with a named instance sharing the same physical Redis database.
  const prefix = 'alemonjs:db:' + (id ? '~' + id + ':' : '') + plugin + ':';
  const client = getIoRedis(id);
  const key = (value: string) => prefix + validKey(value);
  const execute = redisExecutor(client, id);

  async function scan({ cursor = '0', count = 100, prefix: filter = '' }: ScanOptions = {}): Promise<{ cursor: string; keys: string[] }> {
    if (typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(count) || count < 1 || count > 1000)
      throw new RangeError('无效的 Redis 游标或扫描数量');
    // ioredis keyPrefix does not apply to SCAN patterns or returned key names.
    const base = (client.options.keyPrefix ?? '') + prefix;
    const start = base + validKey(filter, true);
    const result = await execute(false, r => r.scan(cursor, 'MATCH', literal(start) + '*', 'COUNT', count));
    if (
      !Array.isArray(result) ||
      typeof result[0] !== 'string' ||
      !/^\d+$/.test(result[0]) ||
      !Array.isArray(result[1]) ||
      (cursor !== '0' && result[0] === cursor)
    )
      throw new RedisStoreError('INVALID_RESPONSE');
    const keys = result[1].filter(k => typeof k === 'string' && k.startsWith(start) && k.length > base.length).map(k => k.slice(base.length));
    return { cursor: result[0], keys };
  }

  async function* scanIterator({ prefix: filter, count }: Omit<ScanOptions, 'cursor'> = {}) {
    let cursor = '0';
    const seen = new Set<string>();
    do {
      if (seen.has(cursor)) throw new RedisStoreError('INVALID_RESPONSE');
      seen.add(cursor);
      const page = await scan({ cursor, prefix: filter, count });
      yield* page.keys;
      cursor = page.cursor;
    } while (cursor !== '0');
  }

  return {
    prefix,
    async get(k: string): Promise<string | null> {
      const target = key(k);
      return execute(false, r => r.get(target));
    },
    async getBuffer(k: string): Promise<Buffer | null> {
      const target = key(k);
      return execute(false, r => r.getBuffer(target));
    },
    async set(k: string, value: string | Buffer, options: SetOptions = {}): Promise<boolean> {
      const target = key(k);
      const { ttl, nx = false, xx = false } = options;
      if (typeof value !== 'string' && !Buffer.isBuffer(value)) throw new TypeError('Redis 值必须是字符串或 Buffer');
      if (Object.keys(options).some(field => !['ttl', 'nx', 'xx'].includes(field)) || typeof nx !== 'boolean' || typeof xx !== 'boolean' || (nx && xx))
        throw new TypeError('无效的 Redis SET 选项');
      const args: (string | number)[] = [];
      if (ttl !== undefined) args.push('EX', seconds(ttl));
      if (nx || xx) args.push(nx ? 'NX' : 'XX');
      const data = Buffer.isBuffer(value) ? Buffer.from(value) : value;
      const result = await execute(true, r => r.call('SET', target, data, ...args));
      if (result === 'OK') return true;
      if (result === null && (nx || xx)) return false;
      throw new RedisStoreError('INVALID_RESPONSE');
    },
    async del(...keys: string[]) {
      if (!keys.length) throw new TypeError('至少需要一个 Redis Key');
      const targets = keys.map(key);
      return execute(true, r => r.del(...targets));
    },
    async exists(k: string) {
      const target = key(k);
      return (await execute(false, r => r.exists(target))) > 0;
    },
    async expire(k: string, ttl: number) {
      const target = key(k);
      seconds(ttl);
      return (await execute(true, r => r.expire(target, ttl))) === 1;
    },
    async ttl(k: string) {
      const target = key(k);
      return execute(false, r => r.ttl(target));
    },
    async incr(k: string, by = 1) {
      const target = key(k);
      if (!Number.isSafeInteger(by)) throw new TypeError('步长必须是安全整数');
      return execute(true, r => r.incrby(target, by));
    },
    scan,
    scanIterator
  } as const;
}

export type RedisStore = ReturnType<typeof createRedisStore>;

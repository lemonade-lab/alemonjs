import { Redis, type RedisOptions } from 'ioredis';
import { isDeepStrictEqual } from 'node:util';
import { releaseUpdates } from './kv/queue.js';
import { registry, settleClosures } from './registry';
import { instanceConfig, isBlock, getRedisConfig } from '../config';

export type RedisConfig = Pick<
  RedisOptions,
  | 'host'
  | 'port'
  | 'db'
  | 'username'
  | 'password'
  | 'connectTimeout'
  | 'commandTimeout'
  | 'maxRetriesPerRequest'
  | 'enableOfflineQueue'
  | 'autoResendUnfulfilledCommands'
> & {
  persistence?: { enabled?: boolean; rdb?: boolean; aof?: boolean; aofFsync?: 'always' | 'everysec' | 'no'; saveOnClose?: boolean };
};

function settings(options: RedisOptions, name?: string) {
  const instance = name === undefined ? undefined : instanceConfig(name);
  const source = instance ? instance.source + '.redis' : 'db.redis';
  const value: RedisConfig = instance ? instance.config.redis : getRedisConfig();
  const invalid = (field: string): never => {
    throw new TypeError(source + ' 连接配置无效 ' + field);
  };
  if (!isBlock(value) || (instance && value.host === undefined && value.db === undefined)) invalid('host/db');
  const {
    persistence = {},
    host = '127.0.0.1',
    port = 6379,
    username,
    password = '',
    db = 0,
    connectTimeout = 3000,
    commandTimeout = 3000,
    maxRetriesPerRequest = 3,
    enableOfflineQueue = true,
    autoResendUnfulfilledCommands = false
  } = value;
  const config: RedisOptions = {
    host,
    port,
    username,
    password,
    db,
    connectTimeout,
    commandTimeout,
    maxRetriesPerRequest,
    enableOfflineQueue,
    autoResendUnfulfilledCommands,
    ...Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined))
  };
  if (typeof config.host !== 'string' || !config.host.trim()) invalid('host');
  if ((config.username !== undefined && typeof config.username !== 'string') || typeof config.password !== 'string') invalid('credentials');
  for (const field of ['port', 'db', 'connectTimeout', 'commandTimeout', 'maxRetriesPerRequest'] as const) {
    const n = config[field];
    if (field === 'maxRetriesPerRequest' && n === null) continue;
    // Earlier desktop forms persisted the port and DB as decimal strings.
    const number = typeof n === 'string' && /^\d+$/.test(n) ? Number(n) : n;
    const min = field === 'db' || field === 'maxRetriesPerRequest' ? 0 : 1;
    if (!Number.isSafeInteger(number) || number < min || number > (field === 'port' ? 65535 : 2147483647)) invalid(field);
    config[field] = number;
  }
  for (const field of ['enableOfflineQueue', 'autoResendUnfulfilledCommands'] as const) if (typeof config[field] !== 'boolean') invalid(field);
  if (!isBlock(persistence)) invalid('persistence');
  const { enabled = false, rdb = true, aof = true, aofFsync = 'everysec', saveOnClose = false } = persistence;
  if (![enabled, rdb, aof, saveOnClose].every(x => typeof x === 'boolean') || !['always', 'everysec', 'no'].includes(aofFsync)) invalid('persistence');
  return { config, sourceConfig: { ...value, persistence: { ...persistence } }, persistence: { enabled, rdb, aof, aofFsync, saveOnClose } };
}

const selectedDB = new WeakMap<Redis, number>();

const waiting = new WeakMap<Redis, { promise: Promise<Redis>; cancel: () => void }>();

export class RedisStoreError extends Error {
  constructor(readonly code: 'UNAVAILABLE' | 'READY_TIMEOUT' | 'CLOSED' | 'COMMAND_TIMEOUT' | 'COMMAND_FAILED' | 'WRITE_UNCERTAIN' | 'INVALID_RESPONSE') {
    super('Redis ' + code);
    this.name = 'RedisStoreError';
  }
}

const managedClients = new WeakSet<Redis>();
// Both connections inherit the first caller's effective options. Server-wide
// persistence settings and shutdown BGSAVE must run only once per instance.
type RedisBinding = ReturnType<typeof settings> & { configuredBy?: Redis; saving?: boolean };
const bindings = new WeakMap<Redis, RedisBinding>();
function owner(client: Redis) {
  return managedClients.has(client) ? stores : clients;
}

function createClient(options: RedisOptions, name?: string, managed = false) {
  const sibling = managed ? clients.peek(name) : stores.peek(name);
  const binding: RedisBinding = (sibling && bindings.get(sibling)) ?? settings(sibling?.options ?? options, name);
  const { config, persistence } = binding;
  // Store writes may be non-idempotent. Never replay them after a disconnect.
  const client = new Redis(managed ? { ...config, enableOfflineQueue: false, autoResendUnfulfilledCommands: false } : config);
  if (managed) managedClients.add(client);
  bindings.set(client, binding);
  const retire = () => {
    if (binding.configuredBy === client) binding.configuredBy = undefined;
    owner(client).discard(name, client);
    releaseUpdates(client);
  };
  selectedDB.set(client, config.db);

  let generation = 0;
  client
    .once('end', retire)
    .on('close', () => {
      generation++;
    })
    .on('select', db => selectedDB.set(client, Number(db)))
    .on('error', err => {
      // ioredis reports SELECT rejection as an error event but can still emit ready.
      // Retire this generation before commands can reach the wrong logical DB.
      if ((err as { command?: { name?: string } }).command?.name?.toLowerCase() === 'select') {
        retire();
        waiting.get(client)?.cancel();
        client.disconnect();
        logger.error('Redis SELECT 失败，已关闭该连接');
        return;
      }
      logger.error('Redis client error:', (err as NodeJS.ErrnoException).code ?? 'REDIS_ERROR');
    })
    .on('ready', async () => {
      if (!persistence.enabled || (binding.configuredBy !== client && binding.configuredBy?.status === 'ready')) return;
      binding.configuredBy = client;
      const epoch = ++generation;
      const changes = [
        ['save', persistence.rdb ? '900 1 300 10 60 10000' : ''],
        ['appendonly', persistence.aof ? 'yes' : 'no']
      ];
      if (persistence.aof) changes.push(['appendfsync', persistence.aofFsync]);
      try {
        for (const [key, value] of changes) {
          if (epoch !== generation || owner(client).peek(name) !== client || client.status !== 'ready') return;
          await client.call('CONFIG', 'SET', key, value);
        }
      } catch {
        logger.warn('Redis 服务端持久化设置失败，请检查 CONFIG 权限和服务端配置');
      }
    });
  return client;
}

async function disposeRedis(client: Redis) {
  releaseUpdates(client);
  waiting.get(client)?.cancel();
  if (client.status !== 'ready') {
    client.disconnect();
    return;
  }
  let timer: ReturnType<typeof setTimeout>;
  try {
    const shutdown = async () => {
      const binding = bindings.get(client);
      if (binding?.persistence.saveOnClose && !binding.saving) {
        binding.saving = true;
        try {
          await client.bgsave();
        } catch {
          logger.warn('Redis 关闭前 BGSAVE 失败');
        }
      }
      if (client.status === 'ready') await client.quit();
    };
    await Promise.race([
      shutdown(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Redis 关闭超时')), 5000);
      })
    ]);
  } finally {
    clearTimeout(timer);
    client.disconnect();
  }
}

const clients = registry<Redis>(
  () => global.ioRedis,
  client => {
    global.ioRedis = client;
  },
  disposeRedis
);

// KV and Cache share a private connection per instance. A raw MULTI,
// SELECT, subscription or pipeline cannot alter its protocol state.
let mainStore: Redis | null = null;
const stores = registry<Redis>(
  () => mainStore,
  client => {
    mainStore = client;
  },
  disposeRedis
);
export function getStoreRedis(name?: string) {
  const previous = stores.peek(name) ?? clients.peek(name);
  const binding = previous && bindings.get(previous);
  if (binding && !isDeepStrictEqual(binding.sourceConfig, settings(binding.config, name).sourceConfig)) throw new Error('Redis 配置已变更，请先关闭实例');
  return stores.get(name, () => createClient({}, name, true));
}

export function getIoRedis(config: string | RedisOptions = {}): Redis {
  if (typeof config === 'string') return clients.get(config, () => createClient({}, config));
  if (!isBlock(config) || 'instance' in config) throw new Error('请直接传入 Redis 实例名称');
  return clients.get(undefined, () => createClient(config));
}

export function getRedisStatus(name?: string) {
  return (clients.peek(name) ?? stores.peek(name))?.status ?? 'uninitialized';
}

// Share one bounded readiness wait, including during a reconnect. Do not put
// scoped commands in ioredis' offline queue before the connection is ready.
export function readyClient(client: Redis, name?: string): Promise<Redis> {
  if (owner(client).peek(name) !== client || client.status === 'end') return Promise.reject(new RedisStoreError('CLOSED'));
  if (client.status === 'ready') return Promise.resolve(client);
  const existing = waiting.get(client);
  if (existing) return existing.promise;
  let cancel: () => void;
  const promise = new Promise<Redis>((resolve, reject) => {
    function finish(error?: RedisStoreError) {
      clearTimeout(timer);
      client.off('ready', ready);
      client.off('end', ended);
      waiting.delete(client);
      if (error) reject(error);
      else resolve(client);
    }
    const ready = () => finish(owner(client).peek(name) === client ? undefined : new RedisStoreError('CLOSED'));
    const ended = () => finish(new RedisStoreError('UNAVAILABLE'));
    const timer = setTimeout(() => finish(new RedisStoreError('READY_TIMEOUT')), client.options.connectTimeout);
    cancel = () => finish(new RedisStoreError('CLOSED'));
    client.once('ready', ready).once('end', ended);
  });
  waiting.set(client, { promise, cancel });
  if (client.status === 'wait')
    void client.connect().catch(() => {
      /* ioredis may still be reconnecting */
    });
  return promise;
}

export function assertReady(client: Redis, name?: string) {
  if (owner(client).peek(name) !== client) throw new RedisStoreError('CLOSED');
  if (client.status !== 'ready' || (selectedDB.has(client) && selectedDB.get(client) !== client.options.db)) throw new RedisStoreError('UNAVAILABLE');
}

export async function waitForRedis(name?: string) {
  const client = await readyClient(getIoRedis(name), name);
  assertReady(client, name);
  return client;
}

export async function closeRedis(name?: string) {
  const failures = (await Promise.allSettled([clients.close(name), stores.close(name)])).filter(result => result.status === 'rejected');
  if (failures.length === 1) throw failures[0].reason;
  if (failures.length)
    throw new AggregateError(
      failures.map(f => f.reason),
      'Redis 连接关闭失败'
    );
}
export const closeAllRedis = () => settleClosures([clients.closeAll(), stores.closeAll()]);

export async function checkRedisHealth(name?: string) {
  const client = clients.peek(name) ?? stores.peek(name);
  if (!client || client.status !== 'ready') return false;
  try {
    assertReady(client, name);
    return (await client.ping()) === 'PONG' && owner(client).peek(name) === client;
  } catch {
    return false;
  }
}

export async function manualSave(name?: string) {
  const client = clients.peek(name) ?? stores.peek(name);
  if (!client) throw new Error('Redis client not initialized');
  await readyClient(client, name);
  assertReady(client, name);
  await client.bgsave();
}

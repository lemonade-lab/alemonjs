/**
 * 获得ioredis时，自动链接
 * @module ioredis
 */
import redisClient, { Redis as RedisClient, RedisOptions } from 'ioredis';
import { registry } from './registry';
import { instanceConfig, isBlock, getRedisConfig } from '../config';

type Config = {
  host?: string;
  port?: number;
  password?: string;
  db?: number;
};

/**
 * 获得ioredis客户端
 * @returns
 */
function namedRedis(name: string) {
  const { config, source } = instanceConfig(name);
  const value = config.redis;
  if (
    !isBlock(value) ||
    (value.host === undefined && value.db === undefined) ||
    (value.host !== undefined && (typeof value.host !== 'string' || !value.host.trim())) ||
    (value.port !== undefined && (!Number.isInteger(value.port) || value.port < 1 || value.port > 65535)) ||
    (value.db !== undefined && (!Number.isSafeInteger(value.db) || value.db < 0)) ||
    (value.password !== undefined && typeof value.password !== 'string') ||
    (value.username !== undefined && typeof value.username !== 'string')
  )
    throw new Error(source + '.redis 连接配置无效');
  return value;
}

function createClient(config: Config & RedisOptions, name?: string): RedisClient {
  const redis = name === undefined ? getRedisConfig() : namedRedis(name);
  const { host, port, password, db, ...options } = config;
  const baseConfig = {
    host: '127.0.0.1',
    port: 6379,
    password: '',
    db: 0
  };

  const connectConfig = {
    host: host ?? redis?.host ?? baseConfig.host,
    port: port ?? redis?.port ?? baseConfig.port,
    password: password ?? redis?.password ?? baseConfig.password,
    db: db ?? redis?.db ?? baseConfig.db
  };

  const client = new redisClient({
    username: redis?.username,
    host: connectConfig.host,
    port: connectConfig.port,
    password: connectConfig.password,
    db: connectConfig.db,
    maxRetriesPerRequest: name === undefined ? null : 3,
    ...options
  });

  const persistenceBaseConfig = {
    enabled: name === undefined,
    rdb: true,
    aof: true,
    aofFsync: 'everysec' as const
  };

  // 从配置中获取持久化设置
  const persistenceConfig = {
    enabled: name === undefined ? redis?.persistence?.enabled ?? persistenceBaseConfig.enabled : redis?.persistence?.enabled === true,
    rdb: redis?.persistence?.rdb ?? persistenceBaseConfig.rdb,
    aof: redis?.persistence?.aof ?? persistenceBaseConfig.aof,
    aofFsync: redis?.persistence?.aofFsync ?? persistenceBaseConfig.aofFsync
  };

  // 添加事件监听来配置持久化
  client
    .once('end', () => clients.discard(name, client))
    .on('connect', () => {
      logger.debug('Redis client connected');
    })
    .on('ready', async () => {
      logger.debug('Redis client ready');
      try {
        await applyPersistenceConfig(client, persistenceConfig);
      } catch (error) {
        logger.warn('Failed to apply persistence configuration:', error);
      }
    })
    .on('error', err => {
      logger.error('Redis client error:', (err as NodeJS.ErrnoException).code ?? 'REDIS_ERROR');
    })
    .on('close', () => {
      logger.debug('Redis client connection closed');
    })
    .on('reconnecting', () => {
      logger.debug('Redis client reconnecting');
    });

  return client;
}

/**
 * 应用持久化配置到 Redis 服务器
 */
async function applyPersistenceConfig(
  client: RedisClient,
  persistence: {
    enabled: boolean;
    rdb: boolean;
    aof: boolean;
    aofFsync: string;
  }
): Promise<void> {
  if (!persistence.enabled) {
    logger.info('Redis persistence is disabled');

    return;
  }

  try {
    // 使用大写命令
    if (persistence.rdb) {
      // 设置 RDB 保存条件
      await client.call('CONFIG', 'SET', 'save', '900 1 300 10 60 10000');
      logger.debug('RDB persistence configured');
    } else {
      await client.call('CONFIG', 'SET', 'save', '');
      logger.debug('RDB persistence disabled');
    }

    // 配置 AOF 持久化
    if (persistence.aof) {
      await client.call('CONFIG', 'SET', 'appendonly', 'yes');
      await client.call('CONFIG', 'SET', 'appendfsync', persistence.aofFsync);
      logger.debug(`AOF persistence configured with fsync: ${persistence.aofFsync}`);
    } else {
      await client.call('CONFIG', 'SET', 'appendonly', 'no');
      logger.debug('AOF persistence disabled');
    }

    logger.debug('Redis persistence configuration applied successfully');
  } catch (error) {
    logger.warn('Failed to apply persistence configuration:', error);
  }
}

async function disposeRedis(client: RedisClient) {
  if (client.status !== 'ready') {
    client.disconnect();
    return;
  }
  let timer: ReturnType<typeof setTimeout>;
  try {
    const shutdown = async () => {
      // SAVE affects the entire Redis server. Preserve legacy behavior only for the default client.
      if (global.ioRedis === client) {
        try {
          await client.save();
        } catch {
          logger.warn('Failed to save Redis data before closing');
        }
      }
      await client.quit();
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

const clients = registry<RedisClient>(
  () => global.ioRedis,
  client => {
    global.ioRedis = client;
  },
  disposeRedis
);

export function getIoRedis(config: string | (Config & RedisOptions) = {}): RedisClient {
  if (typeof config === 'string') return clients.get(config, () => createClient({}, config));
  if (!isBlock(config) || 'instance' in config) throw new Error('请直接传入 Redis 实例名称');
  return clients.get(undefined, () => createClient(config));
}

export async function closeRedis(name?: string) {
  await clients.close(name);
}
export const closeAllRedis = clients.closeAll;

export async function checkRedisHealth(name?: string) {
  const client = clients.peek(name);
  if (!client || (name !== undefined && client.status !== 'ready')) return false;
  try {
    return (await client.ping()) === 'PONG';
  } catch {
    return false;
  }
}

export async function manualSave(name?: string) {
  const client = clients.peek(name);
  if (!client) throw new Error('Redis client not initialized');
  try {
    await client.bgsave();
  } catch {
    if (clients.peek(name) !== client) throw new Error('Redis client closed');
    await client.save();
  }
}

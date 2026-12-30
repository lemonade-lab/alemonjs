import { getConfigValue } from 'alemonjs';

export type SqlDialect = 'pgsql' | 'mysql' | 'sqlite';

export const name = '@alemonjs/db';

/**
 * 获取 db 配置（新格式）
 */
export const getDbConfig = () => {
  const value = getConfigValue() || {};

  return value?.db || value[name] || {};
};

/**
 * 获取配置的 dialect
 */
export const getDialect = (): string | undefined => {
  return getDbConfig()?.dialect;
};

/**
 * 获取 SQL 通用配置
 */
export const getSqlConfig = () => {
  const value = getConfigValue() || {};
  const dbValue = getDbConfig();

  return dbValue?.sql || value?.sql || {};
};

/**
 * 获取 MySQL 配置，优先读取 db.mysql，回退到顶层 mysql
 */
export const getMysqlConfig = () => {
  const value = getConfigValue() || {};
  const dbValue = getDbConfig();

  return dbValue?.mysql || value?.mysql || {};
};

/**
 * 获取 PostgreSQL 配置，优先读取 db.pgsql，兼容 pg/postgres/postgresql
 */
export const getPgsqlConfig = () => {
  const value = getConfigValue() || {};
  const dbValue = getDbConfig();

  return dbValue?.pgsql || dbValue?.pg || dbValue?.postgres || dbValue?.postgresql || value?.pgsql || value?.pg || value?.postgres || value?.postgresql || {};
};

/**
 * 获取 Redis 配置，优先读取 db.redis，回退到顶层 redis
 */
export const getRedisConfig = () => {
  const value = getConfigValue() || {};
  for (const section of [value.db, value[name], value]) {
    if (section?.redis !== undefined) return section.redis;
  }
  return {};
};

/**
 * 获取 SQLite 配置，优先读取 db.sqlite，回退到顶层 sqlite
 */
export const getSqliteConfig = () => {
  const value = getConfigValue() || {};
  const dbValue = getDbConfig();

  return dbValue?.sqlite || value?.sqlite || {};
};

/**
 * 获取 Mongo 配置，优先读取 db.mongo，回退到顶层 mongo
 */
export const getMongoConfig = () => {
  const value = getConfigValue() || {};
  const dbValue = getDbConfig();

  return dbValue?.mongo || value?.mongo || {};
};

export type StoreOptions = { instance: string; name?: string };

export function instanceName(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/.test(value) || Object.hasOwn(Object.prototype, value) || value === 'prototype') {
    throw new Error('无效的数据库实例名称');
  }
  return value;
}

export function isBlock(value: unknown): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function instanceConfig(instance: string) {
  const key = instanceName(instance);
  const value = getConfigValue() || {};
  for (const section of ['db', name]) {
    const db = value[section];
    if (db === undefined) continue;
    if (!isBlock(db)) throw new Error(section + ' 配置无效');
    if (db.instances === undefined) continue;
    if (!isBlock(db.instances)) throw new Error(section + '.instances 配置无效');
    if (!Object.hasOwn(db.instances, key)) continue;
    const config = db.instances[key];
    if (!isBlock(config)) throw new Error('数据库实例配置无效: ' + key);
    return { config, key, source: section + '.instances.' + key };
  }
  throw new Error('未配置数据库实例: ' + key);
}

export function storeBinding(input?: string | StoreOptions) {
  if (typeof input === 'string' || input === undefined) return { name: input as string, instance: undefined };
  if (!isBlock(input) || !Object.hasOwn(input, 'instance') || Object.keys(input).some(k => k !== 'name' && k !== 'instance'))
    throw new Error('无效的插件名称或实例选项');
  return { name: input.name, instance: instanceConfig(input.instance) };
}

// Resolve a complete section at a time. Explicit invalid blocks never fall through.
export function defaultStoreSection(key: 'kv' | 'cache' | 'sqlite') {
  const value = getConfigValue() || {};
  for (const source of ['db', name]) {
    const db = value[source];
    if (db === undefined) continue;
    if (!isBlock(db)) throw new TypeError(source + ' 配置无效');
    if (db[key] !== undefined) return db[key];
  }
  return key === 'sqlite' ? value.sqlite : undefined;
}

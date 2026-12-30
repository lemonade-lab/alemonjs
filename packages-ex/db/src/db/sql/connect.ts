import { mkdirSync } from 'fs';
import { dirname, join } from 'path';
import module from 'module';
import { Options, Sequelize } from 'sequelize';
import { registry } from '../registry';
import { instanceConfig, isBlock, SqlDialect, getDialect, getMysqlConfig, getPgsqlConfig, getSqliteConfig } from '../../config';
import { initLogPath, logging } from './utils';

type Config = {
  /**
   * 数据库方言，代码显式传入时优先级最高
   */
  dialect?: SqlDialect | Options['dialect'];
  /**
   * 通用连接 URI
   */
  uri?: string;
  /**
   * 主机
   */
  host?: string;
  /**
   * 端口
   */
  port?: number;
  /**
   * 用户名
   */
  user?: string;
  /**
   * 密码
   */
  password?: string;
  /**
   * 数据库名称
   */
  database?: string;
  /**
   * SQLite 数据库文件路径
   */
  storage?: string;
};

type SqlConnectConfig = {
  uri?: string;
  host?: string;
  port?: number;
  user?: string;
  password?: string;
  database?: string;
  storage?: string;
};

type DialectResolution = {
  dialect: SqlDialect;
  source: 'code' | 'config' | 'auto' | 'fallback';
  warning?: string;
};

const require = module.createRequire(import.meta.url);
const appRequire = module.createRequire(join(process.cwd(), 'package.json'));

const DIALECT_DRIVER_MAP: Record<SqlDialect, string> = {
  pgsql: 'pg',
  mysql: 'mysql2',
  sqlite: 'sqlite3'
};

const normalizeDialect = (dialect?: string): SqlDialect | null => {
  if (!dialect) {
    return null;
  }
  const value = dialect.trim().toLowerCase();

  if (value === 'pgsql' || value === 'pg' || value === 'postgres' || value === 'postgresql') {
    return 'pgsql';
  }
  if (value === 'mysql' || value === 'mariadb') {
    return 'mysql';
  }
  if (value === 'sqlite' || value === 'sqlite3') {
    return 'sqlite';
  }

  return null;
};

function driverPath(driver: string) {
  for (const loader of [appRequire, require]) {
    try {
      return loader.resolve(driver);
    } catch {
      continue;
    }
  }
  return undefined;
}
const isDriverInstalled = (driver: string) => !!driverPath(driver);

const warnDialectFallback = (message: string) => {
  logger.warn(`[@alemonjs/db] ${message}`);
};

const hasSqlConnectConfig = (config: SqlConnectConfig): boolean => {
  return Boolean(config?.uri || config?.host || config?.port || config?.user || config?.password || config?.database);
};

const getConnectConfig = (dialect: SqlDialect, config: Config): SqlConnectConfig => {
  if (dialect === 'pgsql') {
    const pgsql = getPgsqlConfig();

    return {
      uri: config.uri || pgsql?.uri,
      host: config.host || pgsql?.host,
      port: config.port || pgsql?.port,
      user: config.user || pgsql?.user,
      password: config.password || pgsql?.password,
      database: config.database || pgsql?.database
    };
  }

  if (dialect === 'mysql') {
    const mysql = getMysqlConfig();

    return {
      uri: config.uri || mysql?.uri,
      host: config.host || mysql?.host,
      port: config.port || mysql?.port,
      user: config.user || mysql?.user,
      password: config.password || mysql?.password,
      database: config.database || mysql?.database
    };
  }

  const sqlite = getSqliteConfig();

  return {
    storage: config.storage || sqlite?.storage
  };
};

const createSqliteSequelize = (config: Config & Omit<Options, 'dialect'>): Sequelize => {
  const sqlite = getSqliteConfig();
  const { storage, ...options } = config;
  const storagePath = storage || sqlite?.storage || join(process.cwd(), 'data', 'alemonjs.sqlite');

  mkdirSync(dirname(storagePath), { recursive: true });

  return new Sequelize({
    storage: storagePath,
    logging: logging,
    ...options,
    dialect: 'sqlite'
  });
};

const createMysqlSequelize = (config: Config & Omit<Options, 'dialect'>): Sequelize => {
  const mysql = getMysqlConfig();
  const { host, port, user, password, database, uri, ...options } = config;
  const baseConfig = {
    host: '127.0.0.1',
    port: 3306,
    user: 'root',
    password: '',
    database: 'alemonjs'
  };
  const connectConfig = {
    host: host || mysql?.host || baseConfig.host,
    port: port || mysql?.port || baseConfig.port,
    user: user || mysql?.user || baseConfig.user,
    password: password || mysql?.password || baseConfig.password,
    database: database || mysql?.database || baseConfig.database
  };
  const url = uri || mysql?.uri || '';

  return new Sequelize(url || `mysql://${connectConfig.user}:${connectConfig.password}@${connectConfig.host}:${connectConfig.port}/${connectConfig.database}`, {
    logging: logging,
    timezone: '+08:00',
    ...options,
    dialect: 'mysql'
  });
};

const createPgsqlSequelize = (config: Config & Omit<Options, 'dialect'>): Sequelize => {
  const pgsql = getPgsqlConfig();
  const { host, port, user, password, database, uri, ...options } = config;
  const baseConfig = {
    host: '127.0.0.1',
    port: 5432,
    user: 'postgres',
    password: '',
    database: 'alemonjs'
  };
  const connectConfig = {
    host: host || pgsql?.host || baseConfig.host,
    port: port || pgsql?.port || baseConfig.port,
    user: user || pgsql?.user || baseConfig.user,
    password: password || pgsql?.password || baseConfig.password,
    database: database || pgsql?.database || baseConfig.database
  };
  const url = uri || pgsql?.uri || '';

  return new Sequelize(
    url || `postgres://${connectConfig.user}:${connectConfig.password}@${connectConfig.host}:${connectConfig.port}/${connectConfig.database}`,
    {
      logging: logging,
      ...options,
      dialect: 'postgres'
    }
  );
};

const resolveAutoDialect = (config: Config): DialectResolution | null => {
  const candidates: SqlDialect[] = [];
  const pgsqlConfig = getConnectConfig('pgsql', config);
  const mysqlConfig = getConnectConfig('mysql', config);

  if (hasSqlConnectConfig(pgsqlConfig)) {
    candidates.push('pgsql');
  }
  if (hasSqlConnectConfig(mysqlConfig)) {
    candidates.push('mysql');
  }
  candidates.push('sqlite');

  const uniqueCandidates = [...new Set(candidates)];

  for (const dialect of uniqueCandidates) {
    const driver = DIALECT_DRIVER_MAP[dialect];

    if (isDriverInstalled(driver)) {
      return {
        dialect,
        source: 'auto'
      };
    }

    if (dialect !== 'sqlite') {
      warnDialectFallback(`Detected ${dialect} configuration, but package "${driver}" is not installed. Skip ${dialect}.`);
    }
  }

  return null;
};

const resolveDialect = (config: Config): DialectResolution => {
  const codeDialect = normalizeDialect(config.dialect);

  if (codeDialect) {
    const driver = DIALECT_DRIVER_MAP[codeDialect];

    if (isDriverInstalled(driver)) {
      return {
        dialect: codeDialect,
        source: 'code'
      };
    }
    if (isDriverInstalled(DIALECT_DRIVER_MAP.sqlite)) {
      return {
        dialect: 'sqlite',
        source: 'fallback',
        warning: `Requested dialect "${codeDialect}" from code requires package "${driver}". Fallback to "sqlite".`
      };
    }
    throw new Error(
      `Requested dialect "${codeDialect}" from code requires package "${driver}". Package "sqlite3" is also unavailable, SQL support cannot be used.`
    );
  }

  const configDialect = normalizeDialect(getDialect());

  if (configDialect) {
    const driver = DIALECT_DRIVER_MAP[configDialect];

    if (isDriverInstalled(driver)) {
      return {
        dialect: configDialect,
        source: 'config'
      };
    }
    if (isDriverInstalled(DIALECT_DRIVER_MAP.sqlite)) {
      return {
        dialect: 'sqlite',
        source: 'fallback',
        warning: `Requested dialect "${configDialect}" from config requires package "${driver}". Fallback to "sqlite".`
      };
    }
    throw new Error(
      `Requested dialect "${configDialect}" from config requires package "${driver}". Package "sqlite3" is also unavailable, SQL support cannot be used.`
    );
  }

  const autoDialect = resolveAutoDialect(config);

  if (autoDialect) {
    return autoDialect;
  }

  throw new Error('No available SQL driver found. Install one of: "pg", "mysql2", or "sqlite3".');
};

/**
 * @fileoverview 数据库连接模块，支持 PostgreSQL、MySQL 和 SQLite
 * @module sql
 * @description 代码/配置显式指定方言时优先遵守；缺驱动时发出 warning 并尝试回退到 SQLite
 * @returns
 */
function createDefault(config: Config & Omit<Options, 'dialect'>) {
  initLogPath();
  const resolved = resolveDialect(config);
  if (resolved.warning) warnDialectFallback(resolved.warning);
  if (resolved.source === 'auto') logger.debug(`[@alemonjs/db] SQL dialect resolved to "${resolved.dialect}"`);
  const options = config;
  if (resolved.dialect === 'pgsql') return createPgsqlSequelize(options);
  if (resolved.dialect === 'mysql') return createMysqlSequelize(options);
  return createSqliteSequelize(options);
}

function createNamed(name: string) {
  const { config, source } = instanceConfig(name);
  const dialect = typeof config.dialect === 'string' && normalizeDialect(config.dialect);
  if (!dialect) throw new Error(source + '.dialect 必须指定 pgsql、mysql 或 sqlite');
  const db = config[dialect] ?? (dialect === 'pgsql' ? config.pg ?? config.postgres ?? config.postgresql : undefined);
  if (!isBlock(db)) throw new Error(source + '.' + dialect + ' 未配置');
  const driver = DIALECT_DRIVER_MAP[dialect];
  const invalid = () => new Error(source + '.' + dialect + ' 连接配置无效');
  if (dialect === 'sqlite') {
    if (typeof db.storage !== 'string' || !db.storage.trim()) throw invalid();
  } else if (db.uri !== undefined) {
    if (typeof db.uri !== 'string' || !URL.canParse(db.uri)) throw invalid();
    const url = new URL(db.uri);
    if (!(dialect === 'mysql' ? ['mysql:'] : ['postgres:', 'postgresql:']).includes(url.protocol) || !url.hostname || url.pathname.length < 2) throw invalid();
  } else if (
    typeof db.database !== 'string' ||
    !db.database.trim() ||
    ['host', 'user'].some(k => db[k] !== undefined && (typeof db[k] !== 'string' || !db[k].trim())) ||
    (db.password !== undefined && typeof db.password !== 'string') ||
    (db.port !== undefined && (!Number.isInteger(db.port) || db.port < 1 || db.port > 65535))
  )
    throw invalid();

  const dialectModule = driverPath(driver);
  if (!dialectModule) throw new Error(source + ' 缺少驱动 ' + driver);
  try {
    const options: Options = { logging: false, dialectModule: require(dialectModule), dialect: dialect === 'pgsql' ? 'postgres' : dialect };
    if (dialect === 'sqlite') {
      if (db.storage !== ':memory:') mkdirSync(dirname(db.storage), { recursive: true });
      return new Sequelize({ ...options, storage: db.storage });
    }
    if (dialect === 'mysql') options.timezone = '+08:00';
    if (db.uri) return new Sequelize(db.uri, options);
    return new Sequelize(db.database, db.user ?? (dialect === 'mysql' ? 'root' : 'postgres'), db.password ?? '', {
      ...options,
      host: db.host ?? '127.0.0.1',
      port: db.port ?? (dialect === 'mysql' ? 3306 : 5432)
    });
  } catch {
    throw new Error(source + ' SQL 初始化失败，请检查驱动和连接配置');
  }
}

const pools = registry<Sequelize>(
  () => global.sequelize,
  client => {
    global.sequelize = client;
  },
  client => client.close()
);

export function getSequelize(config: string | (Config & Omit<Options, 'dialect'>) = {}): Sequelize {
  if (typeof config === 'string') return pools.get(config, () => createNamed(config));
  if (!isBlock(config) || 'instance' in config) throw new Error('请直接传入 SQL 实例名称');
  return pools.get(undefined, () => createDefault(config));
}

export async function closeSequelize(name?: string) {
  await pools.close(name);
}

export const closeAllSequelize = pools.closeAll;

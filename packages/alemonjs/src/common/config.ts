import type { MediaStorageConfig } from '../application/media-storage.js';
import { validateAccessConfig, type AccessPolicy } from './access-policy.js';
import type { AppsConfig } from './apps-config.js';
import type { Language } from './i18n.js';
import { runtimeScope, scopedResource } from './runtime-scope.js';
import type { ConversationOptions } from '../application/conversation.js';
import type { RateLimitOptions } from '../application/rate-limit.js';
import type { TypingOptions } from '../application/typing.js';
import { readConfigFiles, writeConfigFiles, isFragment } from './config-files.js';
import { readFileSync, existsSync, watch, writeFileSync, mkdirSync, FSWatcher } from 'fs';
import { basename, dirname, isAbsolute, join } from 'path';
import YAML from 'yaml';
import type { Package } from '../types/index.js';
import { logger } from './logger.js';
import { ResultCode } from './variable.js';

type ConfigValue = {
  [key: string]: any;
  /** Framework messages: Chinese by default; changes apply without restarting. */
  language?: Language;
  autoPort?: boolean;
  media?: { storage?: MediaStorageConfig };
  apps?: AppsConfig;
  master_key?: { [key: string]: boolean } | string[];
  master_id?: { [key: string]: boolean } | string[];
  bot_key?: { [key: string]: boolean } | string[];
  bot_id?: { [key: string]: boolean } | string[];
  disabled_text_regular?: string;
  disabled_selects?: { [key: string]: boolean };
  disabled_user_id?: { [key: string]: boolean } | string[];
  disabled_user_key?: { [key: string]: boolean } | string[];
  redirect_regular?: string;
  redirect_target?: string;
  redirect_text_regular?: string;
  redirect_text_target?: string;
  mapping_text?: { regular?: string; target?: string }[];
  processor?: {
    access?: AccessPolicy;
    accessDiagnostics?: boolean;
    channelMentionOnly?: boolean;
    channelMentionOnlyByChannel?: Record<string, boolean>;
    repeated_event_time?: number;
    repeated_user_time?: number;
    /** Opt-in observed message history, quote index and prompt context. */
    conversation?: ConversationOptions;
    rateLimit?: RateLimitOptions;
    /** Automatic QQ C2C input notifications; explicit tasks can use withTyping. */
    autoTyping?: Omit<TypingOptions, 'signal' | 'onError'>;
  };
};

type ConfigListener<T extends ConfigValue = ConfigValue> = (value: T) => void;

class ConfigCore<T extends ConfigValue = ConfigValue> {
  #value: T | null = null;
  #mergedValue: T | null = null;
  #watcher: FSWatcher | null = null;
  #listeners = new Set<ConfigListener<T>>();
  #debounceTimer: ReturnType<typeof setTimeout> | null = null;
  #debounceDelay = 100;
  #argvProxy: { [key: string]: string | null | undefined } | null = null;
  #resolvedDir: string | null = null;
  #initValue: T = {} as T;
  #package: Package | null = null;

  constructor(dir: string, memoryValue?: T) {
    this.#resolvedDir = memoryValue ? null : isAbsolute(dir) ? dir : join(process.cwd(), dir);
    this.#value = memoryValue ?? null;
  }

  #invalidateMergedCache() {
    this.#mergedValue = null;
  }

  #readConfig(strict = false): T | null {
    if (!this.#resolvedDir) {
      return null;
    }

    try {
      const { data: value } = readConfigFiles(this.#resolvedDir);

      validateAccessConfig(value);

      return (value ?? {}) as T;
    } catch (err) {
      if (strict) {
        throw err;
      }
      logger.error({
        code: ResultCode.FailInternal,
        message: 'Config reload rejected',
        data: err instanceof Error ? err.message : String(err)
      });

      return null;
    }
  }

  #applyValue(newValue: T | null) {
    if (newValue === null) {
      return;
    }

    this.#value = newValue;
    this.#invalidateMergedCache();
  }

  #notifyListeners() {
    if (this.#debounceTimer) {
      clearTimeout(this.#debounceTimer);
    }

    this.#debounceTimer = setTimeout(() => {
      this.#debounceTimer = null;

      const val = this.value;

      if (!val) {
        return;
      }

      for (const listener of this.#listeners) {
        try {
          listener(val);
        } catch (err) {
          logger.error({
            code: ResultCode.FailInternal,
            message: 'Config listener error',
            data: err
          });
        }
      }
    }, this.#debounceDelay);
  }

  #ensureWatcher() {
    if (this.#watcher || !this.#resolvedDir) {
      return;
    }

    if (!existsSync(this.#resolvedDir)) {
      return;
    }

    const configFile = basename(this.#resolvedDir);

    this.#watcher = watch(dirname(this.#resolvedDir), (_event, filename) => {
      if (filename && filename !== configFile && !isFragment(configFile, filename)) {
        return;
      }
      const newValue = this.#readConfig();

      if (newValue !== null) {
        this.#applyValue(newValue);
        this.#notifyListeners();
      }
    });
  }

  #init() {
    if (!this.#resolvedDir) {
      return;
    }

    if (!existsSync(this.#resolvedDir)) {
      mkdirSync(dirname(this.#resolvedDir), { recursive: true });
      writeFileSync(this.#resolvedDir, YAML.stringify(this.#initValue), { flag: 'wx', mode: 0o600 });
    }

    this.#applyValue(this.#readConfig(true));
    this.#ensureWatcher();
  }

  get value(): T | null {
    if (!this.#value) {
      this.#init();
    }

    if (this.#mergedValue) {
      return this.#mergedValue;
    }

    this.#mergedValue = {
      ...(this.#value || {}),
      ...(runtimeScope.getStore() ? {} : global?.__options || {})
    } as T;

    return this.#mergedValue;
  }

  /** 原始配置值，不包含启动参数覆盖；供适配器恢复持久化凭据。 */
  get storedValue(): T {
    if (!this.#value) {
      this.#init();
    }

    return (this.#value || {}) as T;
  }

  /**
   * 配置文件绝对路径（供外部做保注释的直接文件读写）
   */
  get path(): string | null {
    return this.#resolvedDir;
  }

  /**
   * 重新读取配置文件并应用。
   * 外部绕过 saveValue 直接改写文件（如保留注释的增量写入）后调用，同步内存值
   */
  reload() {
    if (!this.#resolvedDir || !existsSync(this.#resolvedDir)) {
      return;
    }

    this.#applyValue(this.#readConfig());
    this.#ensureWatcher();
  }

  saveValue(value: T) {
    validateAccessConfig(value);
    if (!this.#resolvedDir) {
      this.#applyValue(value);

      return;
    }

    if (!existsSync(this.#resolvedDir)) {
      this.#init();
    }
    const snapshot = readConfigFiles(this.#resolvedDir);
    const next = YAML.parse(YAML.stringify(value));

    writeConfigFiles(snapshot, next);
    this.#applyValue(next);
    this.#ensureWatcher();
  }

  onWatch(listener: ConfigListener<T>): () => void {
    this.#listeners.add(listener);

    if (!this.#value) {
      this.#init();
    } else {
      this.#ensureWatcher();
    }

    return () => {
      this.#listeners.delete(listener);
    };
  }

  dispose() {
    if (this.#watcher) {
      this.#watcher.close();
      this.#watcher = null;
    }

    if (this.#debounceTimer) {
      clearTimeout(this.#debounceTimer);
      this.#debounceTimer = null;
    }

    this.#listeners.clear();
  }

  get package(): Package | null {
    if (this.#package) {
      return this.#package;
    }

    const dir = process.env.PKG_PATH || join(process.cwd(), 'package.json');

    if (!existsSync(dir)) {
      logger.warn({
        code: ResultCode.FailInternal,
        message: 'package.json not found',
        data: null
      });

      return null;
    }

    try {
      const data = readFileSync(dir, 'utf-8');

      this.#package = JSON.parse(data);
    } catch (err) {
      logger.error({
        code: ResultCode.FailInternal,
        message: 'package.json parse error',
        data: err
      });

      return null;
    }

    return this.#package;
  }

  get argv() {
    if (this.#argvProxy) {
      return this.#argvProxy;
    }

    this.#argvProxy = new Proxy({} as { [key: string]: string | null | undefined }, {
      get(_target, key) {
        if (typeof key === 'symbol') {
          return undefined;
        }

        const index0 = process.argv.indexOf(key);

        if (index0 !== -1) {
          return process.argv[index0 + 1];
        }

        const index = process.argv.indexOf(`--${key}`);

        if (index !== -1) {
          return process.argv[index + 1];
        }

        return null;
      }
    });

    return this.#argvProxy;
  }
}

const configScopeKey = Symbol('config');

export const getConfig = <T extends ConfigValue = ConfigValue>(): ConfigCore<T> => {
  if (runtimeScope.getStore()) {
    return scopedResource(configScopeKey, () => new ConfigCore<T>('', {} as T), undefined);
  }
  if (global?.__config) {
    return global.__config as ConfigCore<T>;
  }

  const configDir = process.env.CFG_PATH || 'alemon.config.yaml';

  global.__config = new ConfigCore<T>(configDir);

  return global.__config as ConfigCore<T>;
};

export const getConfigValue = <T extends ConfigValue = ConfigValue>(): T => {
  return (getConfig<T>()?.value || {}) as T;
};

export const onWatchConfigValue = <T extends ConfigValue = ConfigValue>(callback: ConfigListener<T>): (() => void) => {
  return getConfig<T>().onWatch(callback);
};

export type { ConfigCore, ConfigListener, ConfigValue };

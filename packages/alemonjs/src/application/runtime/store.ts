import type KoaRouter from '@koa/router';
import { TimedMap } from '../time-index.js';
import { recordPluginError } from './plugin-errors.js';
import { drainHttpServers } from '../../common/http-drain.js';
import { FileRegistration, FileTreeView, FileView, findDirectoryMiddleware, type FileSource } from '../file-router/storage.js';
import { runtimeScope, scopedResource, scopedMap } from '../../common/runtime-scope.js';
/**
 * 全部挂在全局变量上，
 * 要求一个nodejs中，
 * 出现不同位置的模块也读取同一个数据
 * @description 存储器
 */
import { getAppGeneration, releaseAppGeneration } from './load-modules/app-import.js';
import { SinglyLinkedList } from '../../common/SinglyLinkedList.js';
import {
  type AppKoaRouter,
  childrenCallbackRes,
  ChildrenCycle,
  EventCycleEnum,
  EventKeys,
  FileRouterStore,
  ResponseRoute,
  StoreMiddlewareItem,
  StoreResponseItem,
  SubscribeValue
} from '../../types';
import { disposeExpose } from '../../application/expose.js';
import { dispatchRuntimeStatusChange } from './lifecycle-callbacks.js';
import { clearActiveContextsByApp } from './context-registry.js';
import { logger, shutdownLogger } from '../../common/logger.js';
export { Logger, logger, shutdownLogger } from '../../common/logger.js';

export type RuntimeAppStatus = 'discovered' | 'loading' | 'ready' | 'failed' | 'disposed';

export type RuntimeAppCapability = {
  event: boolean;
  httpApi: boolean;
  web: boolean;
  panelTitle?: string;
  schedule: boolean;
  expose: boolean;
};

export type RuntimeAppError = {
  message: string;
  stack?: string;
  time: number;
};

export type RuntimeAppRecord = {
  name: string;
  kind: 'main' | 'plugin';
  enabled: boolean;
  status: RuntimeAppStatus;
  rootDir: string;
  mainPath: string;
  error?: RuntimeAppError;
  capabilities: RuntimeAppCapability;
  createdAt: number;
  updatedAt: number;
};
const createCore = (): typeof global.alemonjsCore => ({
  storeState: {},
  storeStateSubscribe: {},
  storeSubscribeList: { create: new Map(), mount: new Map(), unmount: new Map() },
  storeChildrenApp: {},
  runtimeApps: {},
  runtimeAppKoaRouters: {}
});
const coreScopeKey = Symbol('core');

export const getRuntimeCore = () => {
  if (runtimeScope.getStore()) {
    return scopedResource(coreScopeKey, createCore, undefined);
  }

  return (global.alemonjsCore ??= createCore());
};
const appOrder = scopedMap<string, number>();
const configuredAppOrder = scopedMap<string, number>();

export const setConfiguredAppOrder = (names: readonly string[]) => {
  configuredAppOrder.clear();
  names.forEach((name, index) => configuredAppOrder.set(name, index));
  bumpStoreVersion();
};

const configuredAppRank = (name: string) => (name === 'main' ? -1 : configuredAppOrder.get(name) ?? Number.MAX_SAFE_INTEGER);

const orderedChildrenNames = () => Object.keys(getRuntimeCore().storeChildrenApp).sort(
    (left, right) => configuredAppRank(left) - configuredAppRank(right) || (appOrder.get(left) ?? -1) - (appOrder.get(right) ?? -1)
  );

export const isRuntimeAppEventReady = (name: string) => {
  const app = getRuntimeApp(name);

  return !app || app.status === 'ready';
};

const eventChildrenNames = () => orderedChildrenNames().filter(isRuntimeAppEventReady);

export class Core {
  constructor() {
    getRuntimeCore();
  }
  get value() {
    return getRuntimeCore();
  }
}

// Store 版本计数器 — ChildrenApp 注册/卸载时递增，用于脏标记缓存
let _storeVersion = 0;

// A replacement can reuse the same name and path. Compare the actual mounted records.
// Weak membership avoids keeping retired plugin code alive through long-running messages.
type MountCheck = (name: string) => boolean;
const mountSnapshots = new WeakMap<object, { version: number; check: MountCheck }>();

export function captureEventMounts() {
  const core = getRuntimeCore();
  const cached = mountSnapshots.get(core);

  if (cached?.version === _storeVersion) {
    return cached.check;
  }
  const version = _storeVersion;
  const names = new Set(Object.keys(core.storeChildrenApp));
  const ready = new WeakSet([...names].filter(isRuntimeAppEventReady).map(name => core.storeChildrenApp[name]));
  const check = (name: string) => {
    if (version === _storeVersion) {
      return true;
    }
    const current = core.storeChildrenApp[name];

    return current ? ready.has(current) && isRuntimeAppEventReady(name) : !names.has(name);
  };

  mountSnapshots.set(core, { version, check });

  return check;
}

const createEmptyRuntimeCapabilities = (): RuntimeAppCapability => ({
  event: false,
  httpApi: false,
  web: false,
  schedule: false,
  expose: false
});

const logRuntimeAppStatus = (
  level: 'debug' | 'info' | 'warn',
  record: Pick<RuntimeAppRecord, 'name' | 'kind' | 'status' | 'capabilities'> & {
    error?: RuntimeAppError;
  }
) => {
  if (!global.logger?.[level]) {
    return;
  }

  global.logger[level]({
    message: 'runtime app status',
    data: {
      app: record.name,
      kind: record.kind,
      status: record.status,
      capabilities: record.capabilities,
      error: record.error?.message ?? null
    }
  });
};

const normalizeRuntimeAppError = (error?: unknown): RuntimeAppError | undefined => {
  if (!error) {
    return undefined;
  }

  if (error instanceof Error) {
    return {
      message: error.message,
      stack: error.stack,
      time: Date.now()
    };
  }

  return {
    message: typeof error === 'string' ? error : 'Unknown runtime app error',
    time: Date.now()
  };
};

const sameRuntimeAppCapabilities = (left: RuntimeAppCapability, right: RuntimeAppCapability) => {
  return (
    left.event === right.event
    && left.httpApi === right.httpApi
    && left.web === right.web
    && left.panelTitle === right.panelTitle
    && left.schedule === right.schedule
    && left.expose === right.expose
  );
};

const sameRuntimeAppError = (left?: RuntimeAppError, right?: RuntimeAppError) => {
  if (!left && !right) {
    return true;
  }

  if (!left || !right) {
    return false;
  }

  return left.message === right.message && left.stack === right.stack;
};

const getRuntimeAppStore = (): Record<string, RuntimeAppRecord> => {
  if (!getRuntimeCore().runtimeApps) {
    getRuntimeCore().runtimeApps = {};
  }

  return getRuntimeCore().runtimeApps;
};

const getRuntimeAppKoaRouterStore = (): Record<string, AppKoaRouter[]> => {
  if (!getRuntimeCore().runtimeAppKoaRouters) {
    getRuntimeCore().runtimeAppKoaRouters = {};
  }

  return getRuntimeCore().runtimeAppKoaRouters;
};

export const registerRuntimeApp = (
  record: Omit<RuntimeAppRecord, 'createdAt' | 'updatedAt' | 'capabilities'> & {
    capabilities?: Partial<RuntimeAppCapability>;
  }
) => {
  const runtimeApps = getRuntimeAppStore();
  const current = runtimeApps[record.name];
  const now = Date.now();
  const nextCapabilities = {
    ...(current?.capabilities ?? createEmptyRuntimeCapabilities()),
    ...(record.capabilities ?? {})
  };

  runtimeApps[record.name] = {
    name: record.name,
    kind: record.kind,
    enabled: record.enabled,
    status: record.status,
    rootDir: record.rootDir,
    mainPath: record.mainPath,
    error: record.error,
    capabilities: nextCapabilities,
    createdAt: current?.createdAt ?? now,
    updatedAt: now
  };

  if (getRuntimeCore().storeChildrenApp[record.name] && ((current?.status ?? 'ready') === 'ready') !== (record.status === 'ready')) {
    bumpStoreVersion();
  }

  if (current?.status !== record.status && process.env.NODE_ENV === 'development') {
    logRuntimeAppStatus('debug', runtimeApps[record.name]);
  }

  return runtimeApps[record.name];
};

export const updateRuntimeAppStatus = (name: string, status: RuntimeAppStatus, error?: unknown) => {
  const runtimeApps = getRuntimeAppStore();
  const current = runtimeApps[name];

  if (!current) {
    return;
  }

  const normalizedError = normalizeRuntimeAppError(error);
  const previousStatus = current.status;

  if (current.status === status && sameRuntimeAppError(current.error, normalizedError)) {
    return current;
  }

  if (status === 'failed') { recordPluginError(name, 'load', error); }
  current.status = status;
  current.updatedAt = Date.now();
  current.error = normalizedError;
  if ((previousStatus === 'ready') !== (status === 'ready')) {
    bumpStoreVersion();
  }

  const level = status === 'failed' ? 'warn' : status === 'disposed' ? 'info' : 'debug';

  logRuntimeAppStatus(level, current);
  void dispatchRuntimeStatusChange({
    appName: name,
    previousStatus,
    status,
    error: normalizedError
      ? {
          message: normalizedError.message,
          time: normalizedError.time
        }
      : undefined
  });

  return current;
};

export const updateRuntimeAppCapabilities = (name: string, capabilities: Partial<RuntimeAppCapability>) => {
  const runtimeApps = getRuntimeAppStore();
  const current = runtimeApps[name];

  if (!current) {
    return;
  }

  const nextCapabilities = {
    ...current.capabilities,
    ...capabilities
  };

  if (sameRuntimeAppCapabilities(current.capabilities, nextCapabilities)) {
    return current;
  }

  current.capabilities = nextCapabilities;
  current.updatedAt = Date.now();

  return current;
};

export const setRuntimeAppKoaRouters = <T extends AppKoaRouter>(name: string, koaRouters?: T | T[]): T[] => {
  const koaRouterStore = getRuntimeAppKoaRouterStore();

  if (!koaRouters) {
    Reflect.deleteProperty(koaRouterStore, name);

    return [];
  }

  const normalizedRouters = (Array.isArray(koaRouters) ? koaRouters : [koaRouters]).filter(Boolean);

  koaRouterStore[name] = normalizedRouters;

  return normalizedRouters;
};

// Cross-package routers cannot be checked with instanceof. Middleware-only
// wrappers participate in dispatch but do not provide route registration.
const registrationMethods = [
  'get', 'head', 'post', 'put', 'patch', 'delete', 'del', 'options', 'all',
  'use', 'prefix', 'param', 'register', 'redirect', 'route', 'url', 'match', 'middleware'
] as const;

type RegisteredRouter = AppKoaRouter & Pick<KoaRouter, (typeof registrationMethods)[number]>;

const supportsRegistration = (router: AppKoaRouter): router is RegisteredRouter => {
  return registrationMethods.every(method => typeof Reflect.get(router, method) === 'function');
};

export function getRuntimeAppKoaRouters(name: string): RegisteredRouter[];
export function getRuntimeAppKoaRouters(name: string, includeMiddlewareOnly: true): AppKoaRouter[];
export function getRuntimeAppKoaRouters(name: string, includeMiddlewareOnly = false) {
  const routers = getRuntimeAppKoaRouterStore()[name] ?? [];

  return includeMiddlewareOnly ? routers : routers.filter(supportsRegistration);
}

export const clearRuntimeAppKoaRouters = (name: string) => {
  const koaRouterStore = getRuntimeAppKoaRouterStore();

  Reflect.deleteProperty(koaRouterStore, name);
};

export function listRuntimeAppKoaRouters(): { name: string; routers: RegisteredRouter[] }[];
export function listRuntimeAppKoaRouters(includeMiddlewareOnly: true): { name: string; routers: AppKoaRouter[] }[];
export function listRuntimeAppKoaRouters(includeMiddlewareOnly = false) {
  return Object.entries(getRuntimeAppKoaRouterStore())
    .sort(([left], [right]) => {
      if (left === 'main' && right !== 'main') {
        return -1;
      }
      if (left !== 'main' && right === 'main') {
        return 1;
      }

      return left.localeCompare(right);
    })
    .map(([name, routers]) => ({
      name,
      routers: includeMiddlewareOnly ? [...routers] : routers.filter(supportsRegistration)
    }));
}

export const getRuntimeApp = (name: string) => {
  return getRuntimeAppStore()[name];
};

export const toRuntimeAppSnapshot = (item: RuntimeAppRecord) => ({
  ...item,
  capabilities: { ...item.capabilities },
  error: item.error
    ? {
        message: item.error.message,
        time: item.error.time
      }
    : undefined
});

export const listRuntimeApps = () => {
  return Object.values(getRuntimeAppStore())
    .sort((left, right) => {
      if (left.name === 'main' && right.name !== 'main') {
        return -1;
      }
      if (left.name !== 'main' && right.name === 'main') {
        return 1;
      }

      return left.name.localeCompare(right.name);
    })
    .map(toRuntimeAppSnapshot);
};

export const disposeRuntimeApp = (name: string) => {
  clearRuntimeAppKoaRouters(name);
  releaseAppGeneration(name, getAppGeneration(name));

  return updateRuntimeAppStatus(name, 'disposed');
};

export const disposeAllRuntimeApps = () => {
  const runtimeApps = listRuntimeApps();

  runtimeApps.forEach(app => {
    disposeRuntimeApp(app.name);
  });

  return runtimeApps;
};

export const hasRuntimeAppCapability = (name: string, capability: keyof RuntimeAppCapability) => {
  return Boolean(getRuntimeApp(name)?.capabilities?.[capability]);
};

export const bumpStoreVersion = () => {
  _storeVersion++;
};

export const fileSource: FileSource = {
  version: () => (runtimeScope.getStore() ? undefined : _storeVersion),
  apps: () => {
    const apps = getRuntimeCore().storeChildrenApp;

    return eventChildrenNames().map(name => apps[name]);
  }
};

// 保留旧版公开入口，文件集合及树缓存统一由 file-router 管理。
export class Response extends FileView<StoreResponseItem[]> {
  constructor() {
    super(fileSource, apps => apps.flatMap(app => app.response));
  }
}

export class Middleware extends FileView<StoreMiddlewareItem[]> {
  constructor() {
    super(fileSource, apps => apps.flatMap(app => app.middleware));
  }
}

/** @deprecated 已被 ResponseTree 替代，保留仅为兼容 */
export class ResponseMiddleware {
  find(name: string, stateKey: string) {
    if (typeof name !== 'string' || typeof stateKey !== 'string' || !isRuntimeAppEventReady(name)) {
      return [];
    }
    const app = getRuntimeCore().storeChildrenApp[name];

    return app ? findDirectoryMiddleware(app, stateKey) : [];
  }
}

export class MiddlewareTree extends FileTreeView {
  constructor() {
    super(fileSource, 'middleware');
  }
}

export class ResponseTree extends FileTreeView {
  constructor() {
    super(fileSource, 'response');
  }
}

const attachRouteAppName = (appName: string, routes: ResponseRoute[] = []): ResponseRoute[] => {
  return routes.map(route => ({
    ...route,
    appName,
    children: route.children ? attachRouteAppName(appName, route.children) : route.children
  }));
};

export class ResponseRouter {
  #cache: any[] | null = null;
  #cacheVersion = -1;

  get value() {
    if (!runtimeScope.getStore() && this.#cacheVersion === _storeVersion && this.#cache !== null) {
      return this.#cache;
    }
    const data = eventChildrenNames().map(key => {
      if (!getRuntimeCore().storeChildrenApp[key].register) {
        return [];
      }
      if (getRuntimeCore().storeChildrenApp[key].register?.responseRouter) {
        return attachRouteAppName(key, getRuntimeCore().storeChildrenApp[key].register?.responseRouter?.current ?? []);
      }

      if (getRuntimeCore().storeChildrenApp[key].register?.response) {
        return attachRouteAppName(key, getRuntimeCore().storeChildrenApp[key].register?.response?.current ?? []);
      }

      return [];
    });

    this.#cache = data.flat();
    this.#cacheVersion = runtimeScope.getStore() ? -1 : _storeVersion;

    return this.#cache;
  }
}

export class MiddlewareRouter {
  #cache: any[] | null = null;
  #cacheVersion = -1;

  get value() {
    if (!runtimeScope.getStore() && this.#cacheVersion === _storeVersion && this.#cache !== null) {
      return this.#cache;
    }
    const data = eventChildrenNames().map(key => {
      if (!getRuntimeCore().storeChildrenApp[key].register) {
        return [];
      }
      if (getRuntimeCore().storeChildrenApp[key].register?.middlewareRouter) {
        return attachRouteAppName(key, getRuntimeCore().storeChildrenApp[key].register?.middlewareRouter?.current ?? []);
      }
      if (getRuntimeCore().storeChildrenApp[key].register?.middleware) {
        return attachRouteAppName(key, getRuntimeCore().storeChildrenApp[key].register?.middleware?.current ?? []);
      }

      return [];
    });

    this.#cache = data.flat();
    this.#cacheVersion = runtimeScope.getStore() ? -1 : _storeVersion;

    return this.#cache;
  }
}

export class SubscribeList<T extends EventKeys> {
  #select: T;
  #choice: EventCycleEnum;
  constructor(choice: EventCycleEnum, select: T) {
    this.#select = select;
    this.#choice = choice;
    // 如果不存在，则初始化
    if (!getRuntimeCore().storeSubscribeList[this.#choice].has(this.#select)) {
      getRuntimeCore().storeSubscribeList[this.#choice].set(this.#select, new SinglyLinkedList());
    }
  }

  get value() {
    return getRuntimeCore().storeSubscribeList[this.#choice].get(this.#select);
  }
}

/**
 * 纯函数版 SubscribeList 访问 — 避免每次创建类实例的 GC 开销
 */
export const getSubscribeList = <T extends EventKeys>(choice: EventCycleEnum, select: T): SinglyLinkedList<SubscribeValue> => {
  if (!getRuntimeCore().storeSubscribeList[choice].has(select)) {
    getRuntimeCore().storeSubscribeList[choice].set(select, new SinglyLinkedList());
  }

  return getRuntimeCore().storeSubscribeList[choice].get(select);
};

export class StateSubscribe {
  #name: string = null;
  constructor(name: string) {
    this.#name = name;
    if (!getRuntimeCore().storeStateSubscribe[name]) {
      getRuntimeCore().storeStateSubscribe[name] = [];
    }
  }

  on(callback: (value: boolean) => void) {
    getRuntimeCore().storeStateSubscribe[this.#name].push(callback);
  }

  un(callback: (value: boolean) => void) {
    getRuntimeCore().storeStateSubscribe[this.#name] = getRuntimeCore().storeStateSubscribe[this.#name].filter(cb => cb !== callback);
  }

  get value() {
    return getRuntimeCore().storeStateSubscribe[this.#name];
  }
}

/**
 * @deprecated 废弃。指令管理可直接配置禁用正则
 */
class StateProxy {
  create(value: Record<string, boolean> = {}) {
    return new Proxy(value, {
      get(target, prop: string) {
        return prop in target ? target[prop] : false;
      },
      set(target, prop: string, value: boolean) {
        target[prop] = value;
        // 通知所有订阅者
        if (getRuntimeCore().storeStateSubscribe[prop]) {
          for (const callback of getRuntimeCore().storeStateSubscribe[prop]) {
            callback(value);
          }
        }

        return true; // 表示设置成功
      }
    });
  }
}

/**
 * @deprecated 废弃。指令管理可直接配置禁用正则
 */
export class State {
  #name: string = null;
  /**
   *
   * @param name
   * @param defaultValue 默认，允许匹配
   */
  constructor(name: string, defaultValue = true) {
    this.#name = name;
    // 不存在，需要初始化
    if (!getRuntimeCore().storeState) {
      // 初始化全局状态
      getRuntimeCore().storeState = new StateProxy().create();
    }
    // 如果不存在则设置默认值
    if (!(name in getRuntimeCore().storeState)) {
      getRuntimeCore().storeState[name] = defaultValue;
    }
  }
  get value() {
    return getRuntimeCore().storeState[this.#name];
  }
  set value(value: boolean) {
    getRuntimeCore().storeState[this.#name] = value;
  }
}

export class ChildrenApp {
  // 名字
  #name = null;
  #files = new FileRegistration();
  // 周期
  #cycle: ChildrenCycle = null;

  // create
  constructor(name = 'main') {
    this.#name = name;
  }

  #registerRes: childrenCallbackRes = {};

  register(config: childrenCallbackRes): FileRouterStore {
    const files = this.#files.register(config?.fileRouter?.(this.#name));

    this.#registerRes = config ?? {};

    return files;
  }

  pushResponse(data: StoreResponseItem[]) {
    this.#files.pushResponse(data);
  }

  pushResponseMiddleware(data: FileRouterStore['responseMiddleware']) {
    this.#files.pushResponseMiddleware(data);
  }

  pushMiddleware(data: StoreMiddlewareItem[]) {
    this.#files.pushMiddleware(data);
  }

  /**
   * 推送周期
   * @param data
   */
  pushCycle(data: ChildrenCycle) {
    this.#cycle = data;
  }

  /**
   * 挂载
   */
  on() {
    if (!appOrder.has(this.#name)) {
      appOrder.set(this.#name, appOrder.size);
    }
    getRuntimeCore().storeChildrenApp[this.#name] = {
      name: this.#name,
      ...this.#files.snapshot(),
      cycle: this.#cycle,
      register: this.#registerRes
    };
    bumpStoreVersion();
  }

  /**
   * 卸载
   */
  un() {
    // 清理 expose 注册
    disposeExpose(this.#name);
    // 清理该应用还未结束的交互上下文
    clearActiveContextsByApp(this.#name);
    for (const subscriptions of Object.values(getRuntimeCore().storeSubscribeList)) {
      for (const list of subscriptions.values()) {
        list.removeWhere(item => item.appName === this.#name);
      }
    }
    // 清理
    Reflect.deleteProperty(getRuntimeCore().storeChildrenApp, this.#name);
    bumpStoreVersion();
  }

  /**
   * 获取
   */
  get value() {
    if (!getRuntimeCore().storeChildrenApp[this.#name]) {
      this.on();
    }

    return getRuntimeCore().storeChildrenApp[this.#name];
  }
}

export const getChildrenApp = (name: string) => {
  return getRuntimeCore().storeChildrenApp[name] ?? null;
};

export const listChildrenApps = () => {
  return orderedChildrenNames().map(name => getRuntimeCore().storeChildrenApp[name]);
};

export const ProcessorEventAutoClearMap: Map<unknown, unknown> = scopedMap(() => new TimedMap<string, number>(time => time));

export const ProcessorEventUserAutoClearMap: Map<unknown, unknown> = scopedMap(() => new TimedMap<string, number>(time => time));

// 初始化核心数据
export const core = new Proxy(new Core().value, {
  get(_target, property) {
    return Reflect.get(getRuntimeCore(), property);
  },
  set(_target, property, value) {
    return Reflect.set(getRuntimeCore(), property, value);
  }
});

// 监听退出
let stopping = false;
const shutdown = async (reason: string) => {
  if (stopping) {
    return;
  }

  stopping = true;
  const drain = drainHttpServers();

  if (drain !== undefined) {
    await drain;
  }
  logger.info?.(`[alemonjs][${reason}] 收到信号，正在关闭...`);
  await shutdownLogger();
  // Preserve an explicit startup failure when a replacement worker disconnects.
  process.exit(process.exitCode ?? 0);
};

// 各插件可能加载不同副本，进程退出和共享日志只由首个副本负责。
const shutdownHooks = Symbol.for('alemonjs.runtime.shutdownHooks');
const runtimeProcess = process as NodeJS.Process & { [shutdownHooks]?: boolean };

if (!runtimeProcess?.[shutdownHooks]) {
  ['SIGINT', 'SIGTERM', 'SIGQUIT', 'disconnect'].forEach(sig => {
    runtimeProcess?.on?.(sig, () => void shutdown(sig));
  });

  runtimeProcess?.once?.('beforeExit', code => {
    logger.info?.(`[alemonjs][exit] 进程退出，code=${code}`);
    void shutdownLogger();
  });
  if (runtimeProcess) {
    runtimeProcess[shutdownHooks] = true;
  }
}

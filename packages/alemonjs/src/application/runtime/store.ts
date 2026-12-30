import { runtimeScope, scopedResource, scopedMap } from '../../common/runtime-scope.js';
/**
 * 全部挂在全局变量上，
 * 要求一个nodejs中，
 * 出现不同位置的模块也读取同一个数据
 * @description 存储器
 */
import { SinglyLinkedList } from '../../common/SinglyLinkedList.js';
import {
  childrenCallbackRes,
  ChildrenCycle,
  EventCycleEnum,
  EventKeys,
  FileTreeNode,
  ResponseRoute,
  StoreMiddlewareItem,
  StoreResponseItem,
  SubscribeValue
} from '../../types';
import { disposeExpose } from '../../application/expose.js';
import type KoaRouter from 'koa-router';
import { dispatchRuntimeStatusChange } from './lifecycle-callbacks.js';
import { clearActiveContextsByApp } from './context-registry.js';
import { logger, shutdownLogger } from '../../common/logger.js';
export { Logger, logger, shutdownLogger } from '../../common/logger.js';

export type RuntimeAppStatus = 'discovered' | 'loading' | 'ready' | 'failed' | 'disposed';

export type RuntimeAppCapability = {
  event: boolean;
  httpApi: boolean;
  web: boolean;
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

const orderedChildrenNames = () =>
  Object.keys(getRuntimeCore().storeChildrenApp).sort(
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
    left.event === right.event && left.httpApi === right.httpApi && left.web === right.web && left.schedule === right.schedule && left.expose === right.expose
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

const getRuntimeAppKoaRouterStore = (): Record<string, KoaRouter[]> => {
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

export const setRuntimeAppKoaRouters = (name: string, koaRouters?: KoaRouter | KoaRouter[]) => {
  const koaRouterStore = getRuntimeAppKoaRouterStore();

  if (!koaRouters) {
    Reflect.deleteProperty(koaRouterStore, name);

    return [];
  }

  const normalizedRouters = (Array.isArray(koaRouters) ? koaRouters : [koaRouters]).filter(Boolean);

  koaRouterStore[name] = normalizedRouters;

  return normalizedRouters;
};

export const getRuntimeAppKoaRouters = (name: string) => {
  return getRuntimeAppKoaRouterStore()[name] ?? [];
};

export const clearRuntimeAppKoaRouters = (name: string) => {
  const koaRouterStore = getRuntimeAppKoaRouterStore();

  Reflect.deleteProperty(koaRouterStore, name);
};

export const listRuntimeAppKoaRouters = () => {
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
      routers: [...routers]
    }));
};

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

export class Response {
  #cache: StoreResponseItem[] | null = null;
  #cacheVersion = -1;

  get value() {
    if (!runtimeScope.getStore() && this.#cacheVersion === _storeVersion && this.#cache !== null) {
      return this.#cache;
    }
    const data = eventChildrenNames().map(key => {
      return getRuntimeCore().storeChildrenApp[key].response;
    });

    this.#cache = data.flat();
    this.#cacheVersion = runtimeScope.getStore() ? -1 : _storeVersion;

    return this.#cache;
  }
}

/**
 * @deprecated 已被 ResponseTree 替代，保留仅为兼容
 */
export class ResponseMiddleware {
  find(name: string, stateKey: string) {
    if (typeof name !== 'string' || typeof stateKey !== 'string') {
      return [];
    }
    if (!isRuntimeAppEventReady(name) || !getRuntimeCore().storeChildrenApp[name]) {
      return [];
    }
    const app = getRuntimeCore().storeChildrenApp[name];

    if (!app.middlewareResponse) {
      return [];
    }
    // 找根据
    const state = stateKey.split(':');
    // 慢慢的去掉最后一个。并识别是否存在对应的 middlewareResponse
    const mr: StoreResponseItem[] = [];

    // main:response 不算
    while (state.length > 1) {
      const key = state.join(':');

      if (app.middlewareResponse[key]) {
        mr.push(app.middlewareResponse[key]);
      }
      state.pop();
    }

    return mr;
  }
}

// ─── 文件树构建 ───────────────────────────────────────────────

function createTreeNode(): FileTreeNode {
  return { files: [], children: new Map() };
}

/**
 * 将扁平的 response 数组 + middlewareResponse 字典按 stateKey 层级组装为树
 */
function buildFileTree(files: StoreResponseItem[], middlewareResponse: { [key: string]: StoreResponseItem } | undefined): FileTreeNode {
  const root = createTreeNode();

  for (const file of files) {
    if (!file.stateKey) {
      root.files.push(file);
      continue;
    }
    const parts = file.stateKey.split(':');
    let node = root;

    for (const part of parts) {
      if (!node.children.has(part)) {
        node.children.set(part, createTreeNode());
      }
      node = node.children.get(part)!;
    }
    node.files.push(file);
  }

  if (middlewareResponse) {
    for (const [key, mw] of Object.entries(middlewareResponse)) {
      const parts = key.split(':');
      let node = root;

      for (const part of parts) {
        if (!node.children.has(part)) {
          node.children.set(part, createTreeNode());
        }
        node = node.children.get(part)!;
      }
      node.middleware = mw;
    }
  }

  return root;
}

/**
 * 合并两棵文件树
 */
function mergeFileTree(target: FileTreeNode, source: FileTreeNode) {
  target.files.push(...source.files);

  if (source.middleware) {
    if (!target.middleware) {
      target.middleware = source.middleware;
    } else {
      console.warn(`[mergeFileTree] middleware conflict at same stateKey, keeping first (${target.middleware.path}), discarding (${source.middleware.path})`);
    }
  }

  for (const [key, child] of source.children) {
    if (target.children.has(key)) {
      mergeFileTree(target.children.get(key), child);
    } else {
      target.children.set(key, child);
    }
  }
}

const attachRouteAppName = (appName: string, routes: ResponseRoute[] = []): ResponseRoute[] => {
  return routes.map(route => ({
    ...route,
    appName,
    children: route.children ? attachRouteAppName(appName, route.children) : route.children
  }));
};

/**
 * 中间件文件树 — 替代扁平 Middleware 数组
 * 复用 buildFileTree / mergeFileTree，无 middlewareResponse（中间件无嵌套中间件概念）
 */
export class MiddlewareTree {
  #cache: FileTreeNode | null = null;
  #cacheVersion = -1;

  get value(): FileTreeNode {
    if (!runtimeScope.getStore() && this.#cacheVersion === _storeVersion && this.#cache !== null) {
      return this.#cache;
    }

    const root = createTreeNode();

    for (const appKey of eventChildrenNames()) {
      const app = getRuntimeCore().storeChildrenApp[appKey];
      const subTree = buildFileTree(app.middleware ?? [], undefined);

      mergeFileTree(root, subTree);
    }

    this.#cache = root;
    this.#cacheVersion = runtimeScope.getStore() ? -1 : _storeVersion;

    return this.#cache;
  }
}

/**
 * 文件响应体树 — 替代扁平 Response + ResponseMiddleware 的组合
 */
export class ResponseTree {
  #cache: FileTreeNode | null = null;
  #cacheVersion = -1;

  get value(): FileTreeNode {
    if (!runtimeScope.getStore() && this.#cacheVersion === _storeVersion && this.#cache !== null) {
      return this.#cache;
    }

    const root = createTreeNode();

    for (const appKey of eventChildrenNames()) {
      const app = getRuntimeCore().storeChildrenApp[appKey];
      const subTree = buildFileTree(app.response ?? [], app.middlewareResponse);

      mergeFileTree(root, subTree);
    }

    this.#cache = root;
    this.#cacheVersion = runtimeScope.getStore() ? -1 : _storeVersion;

    return this.#cache;
  }
}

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

export class Middleware {
  #cache: StoreMiddlewareItem[] | null = null;
  #cacheVersion = -1;

  get value() {
    if (!runtimeScope.getStore() && this.#cacheVersion === _storeVersion && this.#cache !== null) {
      return this.#cache;
    }
    const data = eventChildrenNames().map(key => {
      return getRuntimeCore().storeChildrenApp[key].middleware;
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
  // 中间件
  #middleware: StoreMiddlewareItem[] = [];
  // 响应体
  #response: StoreResponseItem[] = [];
  // 响应体下的中间件
  #middlewareResponse: {
    [key: string]: StoreResponseItem;
  } = {};
  // 周期
  #cycle: ChildrenCycle = null;

  // create
  constructor(name = 'main') {
    this.#name = name;
  }

  #registerRes: childrenCallbackRes = {};

  register(config: childrenCallbackRes) {
    this.#registerRes = config;
  }

  /**
   * 推送响应体
   * @param data
   */
  pushResponse(data: StoreResponseItem[]) {
    this.#response = this.#response.concat(data);
  }

  /**
   * 推送响应下的中间件
   */
  pushResponseMiddleware(data: { [key: string]: StoreResponseItem }) {
    this.#middlewareResponse = {
      ...this.#middlewareResponse,
      ...data
    };
  }

  /**
   * 推送中间件
   * @param data
   */
  pushMiddleware(data: StoreMiddlewareItem[]) {
    this.#middleware = this.#middleware.concat(data);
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
      middleware: this.#middleware,
      middlewareResponse: this.#middlewareResponse,
      response: this.#response,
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

export const ProcessorEventAutoClearMap = scopedMap();

export const ProcessorEventUserAutoClearMap = scopedMap();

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
  logger.info?.(`[alemonjs][${reason}] 收到信号，正在关闭...`);
  await shutdownLogger();
  process.exit(0);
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

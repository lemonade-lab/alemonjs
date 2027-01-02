import { ChildrenCycle, Next } from '../cycle';
import { ClientAPI } from '../client';
import { EventKeys, Events } from './map';
import { DataEnums } from '../message';
import { Expose } from '../../application/expose';
import type { Layer } from '@koa/router';
import type { Middleware as KoaMiddleware } from 'koa';
import type { ContextConfiguration } from '../../application/context';

/** Accept plugin routers across package versions without depending on private Router fields. */
export type AppKoaRouter = {
  readonly stack: ReadonlyArray<Pick<Layer, 'name' | 'path' | 'methods'>>;
  routes(): KoaMiddleware<any, any>;
  allowedMethods(): KoaMiddleware<any, any>;
};

type ApiRegistration = ReturnType<typeof import('../../application/api-router/index.js').createApiRouter>['apiRouter'];

/**
 * 当前事件
 * return true → 继续执行下一个 handler
 * return void/false → 停止当前链
 */
export type Current<T extends EventKeys> = (event: Events[T], next: Next) => Promise<boolean | void | undefined> | boolean | void | undefined;

// 返回值类型
export type OnResponseValue<C, T extends EventKeys> = {
  current: C; // current 类型直接使用 callback 的类型
  select: T | T[];
};

/**
 * 定义一个响应
 */
export type OnResponseFunc = <T extends EventKeys, C extends Current<T> | Current<T>[]>(callback: C, select: T | T[]) => OnResponseValue<C, T>;

export type OnResponseReversalFunc = <T extends EventKeys, C extends Current<T> | Current<T>[]>(select: T | T[], callback: C) => OnResponseValue<C, T>;

/**
 * 废弃
 * @deprecated
 */
export type OnResponseReversalFuncBack = <T extends EventKeys, C extends Current<T> | Current<T>[]>(callback: C, select: T | T[]) => OnResponseValue<C, T>;

/**
 * 定义一个中间件
 */
export type OnMiddlewareFunc = <T extends EventKeys, C extends Current<T> | Current<T>[]>(callback: C, select: T | T[]) => OnMiddlewareValue<C, T>;

/**
 *
 */
export type OnMiddlewareReversalFunc = <T extends EventKeys, C extends Current<T> | Current<T>[]>(select: T | T[], callback: C) => OnMiddlewareValue<C, T>;

/**
 * 废弃
 * @deprecated
 */
export type OnMiddlewareReversalFuncBack = <C extends Current<T> | Current<T>[], T extends EventKeys>(callback: C, select: T | T[]) => OnMiddlewareValue<C, T>;

export type OnMiddlewareValue<C, T extends EventKeys> = {
  current: C; // current 类型直接使用 callback 的类型
  select: T | T[];
};

/**
 * 定义子模块
 */
export type DefineChildrenValue = {
  _name: 'app';
  callback: DefineChildrenCallback;
};

export type DefineChildrenFunc = (callback: (() => childrenCallback) | childrenCallback) => DefineChildrenValue;

/**
 * 函数
 */
export type DefinePlatformCallback = (() => Promise<ClientAPI> | ClientAPI) | ClientAPI;
/**
 * 返回值
 */
export type DefinePlatformValue = {
  _name: 'platform';
  callback: DefinePlatformCallback;
};
/**
 * 定义一个平台
 */
export type DefinePlatformFunc = (callback: DefinePlatformCallback) => DefinePlatformValue;

/**
 * 定义选择器
 */
export type OnSelectsFunc = <T extends EventKeys[] | EventKeys>(values: T) => T;

/**
 * 定义数据格式
 */
export type OnDataFormatFunc = (...data: DataEnums[]) => DataEnums[];

export type OnGroupItem<C = any, T extends EventKeys = EventKeys> = OnResponseValue<C, T> | OnMiddlewareValue<C, T>;

export type OnGroupFunc = <C, T extends EventKeys, TFirst extends OnGroupItem<C, T>>(...calls: [TFirst, ...Array<TFirst>]) => TFirst;

export type ResponseRoute = {
  /** 内部归属 appName */
  appName?: string;
  /** 平台类型 */
  platform?: string | string[];
  /** 正则匹配 */
  regular?: RegExp;
  /** 前缀匹配（比正则更快） */
  prefix?: string;
  /** 精确匹配（最快） */
  exact?: string;
  /** 选择事件类型,默认 res */
  selects?: EventKeys | EventKeys[];
  handler: () => Promise<any>;
  children?: ResponseRoute[];
};

export type DefineResponseFunc = (responses: ResponseRoute[]) => { current: ResponseRoute[] };

export type DefineRouterFunc = (routes: ResponseRoute[]) => { current: ResponseRoute[] };

export type defineMiddlewareFunc = (middleware: ResponseRoute[]) => { current: ResponseRoute[] };

export type childrenCallbackRes =
  | {
      /** Dynamic values exposed to console message and image templates. */
      consoleVariables?: Record<string, import('../console.js').ConsoleVariable>;
      /** Explicitly opt in to console automation. */
      consoleActions?: Record<string, import('../workflow.js').WorkflowAction>;
      /** File conventions are bound to the actual application name at mount. */
      fileRouter?: (appName: string) => import('../cycle/index.js').FileRouterStore;
      response?: ReturnType<DefineResponseFunc>;
      middleware?: ReturnType<defineMiddlewareFunc>;
      // 完整的路由机制。
      responseRouter?: ReturnType<DefineRouterFunc>;
      middlewareRouter?: ReturnType<DefineRouterFunc>;
      /** HTTP 文件路由独立于消息文件路由。 */
      apiRouter?: Omit<ApiRegistration, 'clearCache'> & Partial<Pick<ApiRegistration, 'clearCache'>>;
      /** 直接注册 Koa Router */
      koaRouter?: AppKoaRouter | AppKoaRouter[];
      /** Sidebar title for the app's same-origin Web panel. */
      panelTitle?: string;
      /** expose 协议通信实例 */
      expose?: Expose;
      /** 在 responseRouter 前运行的活跃上下文定义。 */
      responseContent?: ContextConfiguration;
      /** 在 middlewareRouter 前运行的活跃上下文定义。 */
      middlewareContent?: ContextConfiguration;
    }
  | undefined;

export type childrenCallback = ChildrenCycle & {
  register?: () => (childrenCallbackRes | undefined) | Promise<childrenCallbackRes | undefined>;
};

export type DefineChildrenCallback = (() => Promise<childrenCallback> | childrenCallback) | childrenCallback;

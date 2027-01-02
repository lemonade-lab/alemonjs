// Public ambient names shared by existing clients and platform loaders.
declare global {
  /** 客户端运行时兼容初始化标记 */
  var __client_loaded: boolean | undefined;
  /** 平台 bootstrap 初始化标记 */
  var __platform_bootstrap_loaded: boolean | undefined;
}

export type BootstrapFlags = Pick<typeof globalThis, '__client_loaded' | '__platform_bootstrap_loaded'>;

import { assertCanMount } from './upgrade-guard.js';
import { openResources, releaseResources } from '../resources.js';
import { beginHandover } from '../handover.js';
import { hasApiFiles } from '../../api-router/discovery.js';
import { defaultApiRouter, releaseDefaultApiRouter } from '../api-router.js';
import { managedDir } from './managed.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { withAppContext } from '../app-context.js';
import { dirname, join } from 'path';
import { existsSync, readFileSync, realpathSync } from 'fs';
import { showErrorModule } from '../../../common/utils.js';
import { createFileRouter } from '../../file-router/discovery.js';
import type { DefineChildrenValue, childrenCallback, childrenCallbackRes } from '../../../types/index.js';
import { ChildrenApp, getRuntimeApp, getChildrenApp } from '../store.js';
import { registerExpose } from '../../../application/expose.js';
import { ResultCode } from '../../../common/variable.js';
import { drainTasks, scheduleCancelByApp, registerAppDir, unregisterAppDir } from '../schedule-store.js';
import { validateContextRegistration } from '../../context.js';
import module from 'module';
import {
  clearRuntimeAppKoaRouters,
  registerRuntimeApp,
  setConfiguredAppOrder,
  setRuntimeAppKoaRouters,
  updateRuntimeAppCapabilities,
  updateRuntimeAppStatus
} from '../store.js';
import { normalizeAppsConfig } from '../../../common/apps-config.js';
import { getConfig } from '../../../common/config.js';
import { borrowImportContext } from '../hook-event-context.js';
import { scopedMap } from '../../../common/runtime-scope.js';
import { isValidPackageName } from '../http/routers/utils.js';
import { releaseAppGeneration, includeApiDirectory, prepareAppGeneration, getAppGeneration, importAppFile } from './app-import.js';
import { dispatchAppDispose, dispatchAppReady, dispatchRuntimeStatusChange } from '../lifecycle-callbacks.js';

const initRequire = () => {};

initRequire.resolve = () => '';
const require = module?.createRequire?.(import.meta.url) ?? initRequire;

export const resolvePackageDir = (appName: string) => {
  if (process.env.ALEMON_RUNTIME_KIND === 'sandbox' && process.env.ALEMON_TEST_PROJECT && !appName.includes('..')) {
    for (const base of ['packages', 'node_modules']) {
      const dir = join(process.env.ALEMON_TEST_PROJECT, base, appName);

      if (existsSync(join(dir, 'package.json'))) { return dir; }
    }
  }
  const managed = managedDir(appName);

  if (managed) {
    return managed;
  }

  return unmanagedPackageDir(appName);
};

export const unmanagedPackageDir = (appName: string) => {
  const resolveWithPaths = require.resolve as typeof require.resolve & {
    paths?: (request: string) => string[] | null;
  };
  const candidatePaths = resolveWithPaths?.paths?.(appName) ?? [];

  for (const basePath of candidatePaths) {
    const packageDir = join(basePath, appName);

    if (existsSync(join(packageDir, 'package.json'))) {
      return packageDir;
    }
  }

  return null;
};

export const resolvePackageEntryFromPackageJson = (packageDir: string) => {
  const packageJsonPath = join(packageDir, 'package.json');

  if (!existsSync(packageJsonPath)) {
    return null;
  }

  try {
    const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf-8')) ?? {};
    const exportsField = pkg?.exports;
    let entry: string | null = null;

    if (typeof exportsField === 'string') {
      entry = exportsField;
    } else if (exportsField && typeof exportsField === 'object') {
      const rootExport = Object.keys(exportsField).some(key => key.startsWith('.')) ? exportsField['.'] : exportsField;

      if (typeof rootExport === 'string') {
        entry = rootExport;
      } else if (rootExport && typeof rootExport === 'object') {
        entry = rootExport.import ?? rootExport.default ?? rootExport.require ?? null;
      }
    }

    if (!entry) {
      entry = pkg?.module ?? pkg?.main ?? 'index.js';
    }

    if (typeof entry !== 'string' || !entry.trim()) {
      return null;
    }

    return join(packageDir, entry);
  } catch {
    return null;
  }
};

const resolvePackageRoot = (startDir: string) => {
  let currentDir = startDir;

  while (currentDir && currentDir !== dirname(currentDir)) {
    if (existsSync(join(currentDir, 'package.json'))) {
      return currentDir;
    }
    currentDir = dirname(currentDir);
  }

  return startDir;
};

const detectDefaultWebRoot = (packageRoot: string) => {
  if (existsSync(join(packageRoot, 'dist', 'index.html'))) {
    return 'dist';
  }
  if (existsSync(join(packageRoot, 'index.html'))) {
    return '';
  }

  return null;
};

const detectWebCapability = (startDir: string) => {
  const packageRoot = resolvePackageRoot(startDir);
  const packageJsonPath = join(packageRoot, 'package.json');

  if (!existsSync(packageJsonPath)) {
    return Boolean(detectDefaultWebRoot(packageRoot));
  }

  try {
    const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf-8')) ?? {};
    const root = pkg?.alemonjs?.web?.root;

    if (typeof root === 'string' && root.trim()) {
      return existsSync(join(packageRoot, root));
    }
  } catch {
    // ignore package parsing failures here; runtime route access still rechecks at request time
  }

  return Boolean(detectDefaultWebRoot(packageRoot));
};

/**
 * 加载子模块
 * @param mainPath
 * @param appName
 * @throws {Error} - 如果 mainPath 无效，抛出错误。
 */
export const loadChildren = (mainPath: string, appName: string) => {
  // Keep the caller as owner across evaluation, factory, registration and mount.
  assertCanMount(appName);

  return borrowImportContext(() => withAppContext(appName, () => loadChildrenInContext(mainPath, appName)));
};

// A timed-out disposer still owns its resources. Never mount over it.
const draining = scopedMap<string, Promise<void>>();

export class DisposalPendingError extends Error {
  constructor(name: string) {
    super(name + ' 的资源释放超时，已阻止重复加载。请等待释放后重试，持续超时需重启机器人进程');
  }
}

const deactivateApp = async (appName: string, status: 'failed' | 'disposed', error?: unknown, cycle = getChildrenApp(appName)?.cycle) => {
  const generation = getAppGeneration(appName);

  clearRuntimeAppKoaRouters(appName);
  releaseDefaultApiRouter(getRuntimeApp(appName));
  updateRuntimeAppStatus(appName, status, error);
  new ChildrenApp(appName).un();
  const cleanup = drainTasks(appName)
    .then(() => dispatchAppDispose(appName, error, cycle))
    .then(() => releaseResources(appName))
    .finally(() => {
      draining.delete(appName);
      releaseAppGeneration(appName, generation);
      scheduleCancelByApp(appName);
      unregisterAppDir(appName);
    });

  draining.set(appName, cleanup);
  let timer: ReturnType<typeof setTimeout>;

  try {
    await Promise.race([
      cleanup,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DisposalPendingError(appName)), 15000);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
};

const loadChildrenInContext = async (mainPath: string, appName: string) => {
  if (!mainPath || typeof mainPath !== 'string') {
    logger.error({
      code: ResultCode.FailParams,
      message: 'The module path is not correct',
      data: null
    });

    return;
  }
  const mainDir = dirname(mainPath);

  openResources(appName);
  const App = new ChildrenApp(appName);
  const kind = appName === 'main' ? 'main' : 'plugin';
  const baseCapabilities = {
    event: false,
    httpApi: hasApiFiles(mainPath),
    web: detectWebCapability(mainDir),
    schedule: false,
    expose: false
  };

  const runtimeApp = registerRuntimeApp({
    name: appName,
    kind,
    enabled: true,
    status: 'discovered',
    rootDir: mainDir,
    mainPath,
    capabilities: baseCapabilities
  });

  updateRuntimeAppStatus(appName, 'loading');

  // 注册应用目录，用于 schedule 自动推断 appName
  registerAppDir(appName, mainDir);

  let app: childrenCallback = null;

  try {
    const generation = getAppGeneration(appName);
    const moduleApp: { default: DefineChildrenValue } = await importAppFile(mainPath, generation);

    if (!moduleApp?.default) {
      throw new Error('The Children is not default');
    }
    if (!moduleApp?.default?._name) {
      throw new Error('The Children name is not correct');
    }
    if (moduleApp.default._name !== 'app') {
      throw new Error('The Children name is not correct');
    }
    if (!moduleApp?.default?.callback) {
      throw new Error('The Children callback is not correct');
    }

    if (typeof moduleApp?.default?.callback !== 'function') {
      app = moduleApp?.default.callback;
    } else {
      app = await moduleApp.default.callback();
    }

    App.pushCycle(app);
    await dispatchRuntimeStatusChange({
      appName,
      previousStatus: 'discovered',
      status: 'loading'
    });

    await app?.onCreated?.();

    const res: childrenCallbackRes = app?.register ? await app.register() : createFileRouter(mainPath);

    validateContextRegistration(res);
    const hasEventCapability = Boolean(
      res && (res?.response || res?.middleware || res?.responseRouter || res?.middlewareRouter || res?.middlewareContent || res?.responseContent)
    );
    const hasExposeCapability = Boolean(res?.expose);
    const hasKoaRouterCapability = Boolean(res?.koaRouter);

    // HTTP file discovery also applies to apps with an explicit message register().
    const apiRouter = res?.apiRouter ?? defaultApiRouter(runtimeApp, mainPath);

    if (res?.apiRouter?.entryDir && existsSync(res.apiRouter.entryDir)) {
      includeApiDirectory(getAppGeneration(appName), res.apiRouter.entryDir);
    }

    const mountedStore = App.register(res);
    const hasFiles = mountedStore.response.length > 0 || mountedStore.middleware.length > 0 || Object.keys(mountedStore.responseMiddleware).length > 0;

    setRuntimeAppKoaRouters(appName, res?.koaRouter);

    // 注册 expose 协议
    if (res?.expose) {
      registerExpose(appName, res.expose.getConfigs());
    }
    updateRuntimeAppCapabilities(appName, {
      ...baseCapabilities,
      panelTitle: baseCapabilities.web && typeof res?.panelTitle === 'string' ? res.panelTitle.trim().slice(0, 48) || undefined : undefined,
      httpApi: apiRouter.available || hasKoaRouterCapability,
      event: hasEventCapability || hasFiles,
      expose: hasExposeCapability
    });

    // 加载完成
    App.on();

    await app?.onMounted?.(mountedStore);
    await dispatchAppReady(appName, mountedStore);
    updateRuntimeAppStatus(appName, 'ready');
  } catch (error) {
    showErrorModule(error);
    await deactivateApp(appName, 'failed', error, app);
  }
};

export const refreshAppPackageOrder = () => {
  const apps = normalizeAppsConfig(getConfig().value?.apps);

  setConfiguredAppOrder(apps.map(app => app.name));

  return apps;
};

const pending = scopedMap<string, Promise<unknown>>();

type PackageOperation = { name?: string; parent?: PackageOperation };
const packageOperations = new AsyncLocalStorage<PackageOperation>();

const managePackage = <T>(appName: string, operation: () => Promise<T>, refreshOrder = true): Promise<T> => {
  if (typeof appName !== 'string' || appName === 'main' || !isValidPackageName(appName)) {
    return Promise.reject(new Error('Invalid application package name: ' + appName));
  }

  const parentOperations = packageOperations.getStore();

  for (let current = parentOperations; current; current = current.parent) {
    if (current.name === appName) {
      return Promise.reject(new Error('Reentrant application package operation: ' + appName));
    }
  }

  const task = (pending.get(appName) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      if (draining.has(appName)) { throw new DisposalPendingError(appName); }
      let parent = parentOperations;

      while (parent && !parent.name) {
        parent = parent.parent;
      }
      const operations: PackageOperation = { name: appName, parent };

      try {
        return await packageOperations.run(operations, () => {
          if (refreshOrder) {
            refreshAppPackageOrder();
          }

          return operation();
        });
      } finally {
        operations.name = undefined;
      }
    });

  pending.set(appName, task);

  return task.finally(() => {
    if (pending.get(appName) === task) {
      pending.delete(appName);
    }
  });
};

const resolvePackage = (appName: string, refresh: boolean) => {
  const packageDir = resolvePackageDir(appName);
  const entry = packageDir && resolvePackageEntryFromPackageJson(packageDir);

  if ((refresh || managedDir(appName)) && entry) {
    if (!existsSync(entry)) {
      throw new Error('The application package entry does not exist: ' + entry);
    }

    return realpathSync(entry);
  }

  try {
    const path = require.resolve(appName);

    if (existsSync(path)) {
      return path;
    }
  } catch (error) {
    if (!entry || !existsSync(entry)) {
      throw error;
    }
  }
  if (entry && existsSync(entry)) {
    return realpathSync(entry);
  }

  throw new Error('The application package entry does not exist: ' + appName);
};

const mountPackage = async (appName: string, reload: boolean) => {
  assertCanMount(appName);
  const current = getRuntimeApp(appName);

  if (current?.status === 'ready' && !reload) {
    return current;
  }

  const refresh = Boolean(current?.mainPath);
  let mountedGeneration: string | undefined;

  try {
    const mainPath = resolvePackage(appName, refresh);

    const activateGeneration = refresh ? prepareAppGeneration(appName, resolvePackageRoot(dirname(mainPath))) : undefined;

    if (current?.status === 'ready') {
      await deactivateApp(appName, 'disposed');
    }
    if (activateGeneration) {
      activateGeneration();
      mountedGeneration = getAppGeneration(appName);
    }
    await loadChildren(mainPath, appName);
  } catch (error) {
    releaseAppGeneration(appName, mountedGeneration);
    if (current?.status !== 'ready') {
      registerRuntimeApp({
        name: appName,
        kind: 'plugin',
        enabled: true,
        status: 'discovered',
        rootDir: current?.rootDir ?? '',
        mainPath: current?.mainPath ?? ''
      });
      updateRuntimeAppStatus(appName, 'failed', error);
    }
    throw error;
  }

  const result = getRuntimeApp(appName);

  if (result?.status !== 'ready') {
    throw new Error(result?.error?.message ?? 'Application failed to load: ' + appName);
  }

  return result;
};

/** Mount an installed application package in the current app process. */
export const loadAppPackage = (appName: string) => managePackage(appName, () => mountPackage(appName, false));

/** Detach an application and await its disposal hooks. */
export const unloadAppPackage = (appName: string) => managePackage(appName, async () => {
    if (getRuntimeApp(appName)?.status === 'ready') {
      await deactivateApp(appName, 'disposed');
    } else {
      await releaseResources(appName);
    }
  });

/** Replace an installed ESM application with the code currently on disk. */
export const reloadAppPackage = (appName: string) => managePackage(appName, async () => {
    const finish = beginHandover(appName, getChildrenApp(appName)?.cycle?.bufferCommands ?? []);

    try {
      return await mountPackage(appName, true);
    } finally {
      finish(getRuntimeApp(appName)?.status === 'ready');
    }
  });

/** Startup loader keeps a failed package from preventing other apps from loading. */
export const loadChildrenFile = async (appName: string) => {
  try {
    await managePackage(appName, () => mountPackage(appName, false), false);
  } catch (error) {
    showErrorModule(error);
  }
};

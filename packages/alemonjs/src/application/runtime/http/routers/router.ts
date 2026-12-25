import { requireAdmin } from '../../console/auth.js';
import { ConsoleError } from '../../console/storage.js';
import { consoleApi } from '../../console/api.js';
import { getAppGeneration, importAppFile } from '../../load-modules/app-import.js';
import { translate } from '../../../../common/i18n.js';
import KoaRouter from 'koa-router';
import fs, { existsSync } from 'fs';
import path, { join, dirname } from 'path';
import { fileURLToPath } from 'node:url';
import mime from 'mime-types';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { formatPath, getModuelFile, safePath, isValidPackageName } from './utils';
import { collectMiddlewares, runMiddlewares } from './middleware';
import { ResultCode } from '../../../../common/index.js';
import {
  RuntimeAppStatus,
  getChildrenApp,
  getRuntimeApp,
  getRuntimeAppKoaRouters,
  hasRuntimeAppCapability,
  listRuntimeAppKoaRouters,
  listRuntimeApps,
  toRuntimeAppSnapshot
} from '../../store.js';
import { dispatchHttpError } from '../../lifecycle-callbacks.js';

const router = new KoaRouter({
  prefix: '/'
});

const coreFrontendRoot = join(dirname(fileURLToPath(import.meta.url)), '../../../../../dist');

const brotli = promisify(brotliCompress);
const compressGzip = promisify(gzip);
// Only cache the built-in panel. Share pending work across simultaneous requests.
const variants = new Map<string, Promise<Buffer | null>>();

function compressedAsset(file: string, version: string, encoding: string) {
  const key = [file, version, encoding].join('\0');
  const cached = variants.get(key);
  if (cached) return cached;

  const pending = fs.promises
    .readFile(file)
    .then(async source => {
      const result = encoding === 'br' ? await brotli(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 7 } }) : await compressGzip(source);

      // Leave room for the extra HTTP headers on small files.
      return result.length + 64 < source.length ? result : null;
    })
    .catch(() => {
      variants.delete(key);
      return null;
    });
  if (variants.size >= 12) variants.delete(variants.keys().next().value);
  variants.set(key, pending);

  return pending;
}

const serveCoreFrontend = async (ctx: KoaRouter.RouterContext, resourcePath = 'index.html') => {
  const file = safePath(coreFrontendRoot, resourcePath);
  const stat = file && fs.statSync(file, { throwIfNoEntry: false });

  if (!stat || !stat.isFile()) return false;

  const ext = path.extname(file);
  const contentType = mime.contentType(ext);
  if (contentType) ctx.set('Content-Type', contentType);
  const compressible = stat.size <= 512 * 1024 && /^\.(html|js|css|svg)$/.test(ext);
  const accept = ctx.get('Accept-Encoding');
  const identity = ctx.acceptsEncodings('identity');
  // Prefer Brotli for browsers listing multiple codecs without weights.
  const encoding =
    compressible && accept
      ? !accept.includes(';') && /(?:^|,)\s*br\s*(?:,|$)/i.test(accept)
        ? 'br'
        : ctx.acceptsEncodings('br', 'gzip', 'identity')
      : identity;
  const version = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('-');
  ctx.vary('Accept-Encoding');
  ctx.status = 200;
  ctx.set('Cache-Control', 'no-cache');
  ctx.set('ETag', 'W/"' + version + '"');
  if (encoding && ctx.fresh) {
    ctx.status = 304;
    return true;
  }

  let data: Buffer | null = null;
  if (encoding && encoding !== 'identity') {
    data = await compressedAsset(file, version, encoding);
    if (data) ctx.set('Content-Encoding', encoding);
  }
  if (!data && !identity) {
    ctx.body = '';
    ctx.status = 406;
    return true;
  }
  ctx.body = data ?? fs.createReadStream(file);
  ctx.length = data?.length ?? stat.size;
  return true;
};

const resolvePackageRoot = (startDir: string) => {
  let currentDir = startDir;

  while (currentDir && currentDir !== path.dirname(currentDir)) {
    if (existsSync(path.join(currentDir, 'package.json'))) {
      return currentDir;
    }
    currentDir = path.dirname(currentDir);
  }

  return startDir;
};

const readWebRootConfig = (packageRoot: string) => {
  const packageJsonPath = path.join(packageRoot, 'package.json');

  if (!existsSync(packageJsonPath)) {
    if (existsSync(path.join(packageRoot, 'dist', 'index.html'))) {
      return 'dist';
    }

    return '';
  }

  const pkg = JSON.parse(fs.readFileSync(packageJsonPath, 'utf-8')) ?? {};
  const configuredRoot = pkg?.alemonjs?.web?.root ?? '';

  if (typeof configuredRoot === 'string' && configuredRoot.trim()) {
    return configuredRoot;
  }

  if (existsSync(path.join(packageRoot, 'dist', 'index.html'))) {
    return 'dist';
  }

  return '';
};

const matchBasePath = (requestPath: string, basePath: string) => {
  if (!basePath) {
    return requestPath;
  }
  if (requestPath === basePath) {
    return '/';
  }
  if (requestPath.startsWith(`${basePath}/`)) {
    return requestPath.slice(basePath.length) || '/';
  }

  return '';
};

const matchApiBasePath = (requestPath: string, basePath: string) => {
  return requestPath === basePath || requestPath.startsWith(`${basePath}/`);
};

const needsTrailingSlashRedirect = (requestUrl: string, basePath: string) => {
  return requestUrl === basePath || requestUrl.startsWith(`${basePath}?`);
};

const getOriginalPathname = (ctx: KoaRouter.RouterContext) => {
  const rawUrl = typeof ctx.originalUrl === 'string' && ctx.originalUrl ? ctx.originalUrl : ctx.url;
  const [pathname] = String(rawUrl).split('?');

  return pathname || '/';
};

const rewriteCtxPath = async (ctx: KoaRouter.RouterContext, nextPath: string, handler: () => Promise<void>) => {
  const search = ctx.querystring ? `?${ctx.querystring}` : '';
  const originalUrl = ctx.url;
  const originalReqUrl = ctx.req.url;

  ctx.url = `${nextPath}${search}`;
  ctx.req.url = `${nextPath}${search}`;

  try {
    await handler();
  } finally {
    ctx.url = originalUrl;
    ctx.req.url = originalReqUrl;
  }
};

const denyRuntimeAppAccess = (ctx: KoaRouter.RouterContext, appName: string, capability: 'httpApi' | 'web') => {
  const runtimeApp = getRuntimeApp(appName);

  if (!runtimeApp?.enabled) {
    ctx.status = 404;
    ctx.body = {
      code: 404,
      message: translate('http.appUnavailable'),
      data: null
    };

    return null;
  }

  if (runtimeApp.status === 'discovered' || runtimeApp.status === 'loading') {
    ctx.status = 503;
    ctx.body = {
      code: 503,
      message: translate('http.appLoading'),
      data: {
        app: appName,
        status: runtimeApp.status
      }
    };

    return null;
  }

  if (runtimeApp.status === 'failed') {
    ctx.status = 500;
    ctx.body = {
      code: 500,
      message: translate('http.appFailed'),
      data: {
        app: appName,
        status: runtimeApp.status,
        lifecycle: 'failed'
      }
    };

    return null;
  }

  if (runtimeApp.status === 'disposed') {
    ctx.status = 410;
    ctx.body = {
      code: 410,
      message: translate('http.appDisposed'),
      data: {
        app: appName,
        status: runtimeApp.status,
        lifecycle: 'disposed'
      }
    };

    return null;
  }

  if (runtimeApp.status !== 'ready' || !hasRuntimeAppCapability(appName, capability)) {
    ctx.status = 404;
    ctx.body = {
      code: 404,
      message: translate('http.capabilityUnavailable'),
      data: null
    };

    return null;
  }

  return runtimeApp;
};

const getRuntimeAppRouters = (appName: string) => {
  const registerRouters = getChildrenApp(appName)?.register?.koaRouter;
  const storedRouters = getRuntimeAppKoaRouters(appName);

  return (storedRouters.length ? storedRouters : Array.isArray(registerRouters) ? registerRouters : registerRouters ? [registerRouters] : []).filter(Boolean);
};

const dispatchAppKoaRouters = async (ctx: KoaRouter.RouterContext, appName: string) => {
  const runtimeApp = getRuntimeApp(appName);

  if (!runtimeApp || !runtimeApp.enabled || runtimeApp.status !== 'ready' || !hasRuntimeAppCapability(appName, 'httpApi')) {
    return false;
  }

  const routers = getRuntimeAppRouters(appName);
  const aliasBases = appName === 'main' ? ['/app'] : [`/apps/${appName}`];

  for (const koaRouter of routers) {
    for (const basePath of aliasBases) {
      const rewrittenPath = matchBasePath(ctx.path, basePath);

      if (!rewrittenPath) {
        continue;
      }

      try {
        const matchedContext = ctx as KoaRouter.RouterContext & { matched?: string[] };
        const beforeMatched = Array.isArray(matchedContext.matched) ? matchedContext.matched.length : 0;
        const beforeStatus = ctx.status;
        const beforeBody = ctx.body;
        const beforeMatchedRoute = (ctx as KoaRouter.RouterContext & { _matchedRoute?: string })._matchedRoute;
        const beforeRouterPath = (ctx as KoaRouter.RouterContext & { routerPath?: string }).routerPath;
        let fallthrough = false;

        await rewriteCtxPath(ctx, rewrittenPath, async () => {
          await koaRouter.routes()(ctx, async () => {
            fallthrough = true;
          });
        });

        const afterMatched = Array.isArray(matchedContext.matched) ? matchedContext.matched.length : 0;
        const afterMatchedRoute = (ctx as KoaRouter.RouterContext & { _matchedRoute?: string })._matchedRoute;
        const afterRouterPath = (ctx as KoaRouter.RouterContext & { routerPath?: string }).routerPath;
        const handled =
          afterMatched > beforeMatched ||
          afterMatchedRoute !== beforeMatchedRoute ||
          afterRouterPath !== beforeRouterPath ||
          ctx.status !== beforeStatus ||
          ctx.body !== beforeBody ||
          !fallthrough;

        if (!handled) {
          continue;
        }

        await rewriteCtxPath(ctx, rewrittenPath, async () => {
          await koaRouter.allowedMethods()(ctx, async () => {});
        });

        return true;
      } catch (error) {
        const handled = await dispatchHttpError({
          ctx,
          error,
          appName,
          path: ctx.path,
          method: ctx.method,
          kind: 'koa-router'
        });

        if (handled) {
          return true;
        }

        logger.warn({
          code: ResultCode.Fail,
          message: `Error request ${ctx.path}:`,
          data: error instanceof Error ? error.message : String(error)
        });
        ctx.status = 500;
        ctx.body = {
          code: 500,
          message: translate('http.routerFailed'),
          error: error instanceof Error ? error.message : String(error)
        };

        return true;
      }
    }
  }

  return false;
};

const isNamespacedHtmlRequest = (ctx: KoaRouter.RouterContext) => {
  if (ctx.method !== 'GET') {
    return false;
  }

  if (ctx.path === '/app' || ctx.path.startsWith('/app/')) {
    return !matchApiBasePath(ctx.path, '/app/api');
  }

  if (!ctx.path.startsWith('/apps/')) {
    return false;
  }

  const [, , appName] = ctx.path.split('/');

  if (!appName) {
    return false;
  }

  return !matchApiBasePath(ctx.path, `/apps/${appName}/api`);
};

const dispatchRegisteredKoaRouters = async (ctx: KoaRouter.RouterContext) => {
  const registeredRouters = listRuntimeAppKoaRouters();
  const candidates = new Set<string>(registeredRouters.map(item => item.name));
  const runtimeApps = listRuntimeApps();

  runtimeApps.forEach(item => {
    if (item.capabilities?.httpApi) {
      candidates.add(item.name);
    }
  });

  for (const appName of candidates) {
    const handled = await dispatchAppKoaRouters(ctx, appName);

    if (handled) {
      return true;
    }
  }

  return false;
};

const serveStaticResource = async (ctx: KoaRouter.RouterContext, appName: string, rootDir: string, resourcePath: string) => {
  const packageRoot = resolvePackageRoot(rootDir);
  let root = '';

  try {
    root = readWebRootConfig(packageRoot);
  } catch (err) {
    const handled = await dispatchHttpError({
      ctx,
      error: err,
      appName,
      path: ctx.path,
      method: ctx.method,
      kind: 'web'
    });

    if (handled) {
      return 'handled';
    }

    ctx.status = 500;
    ctx.body = {
      code: 500,
      message: translate('http.packageFailed'),
      error: err instanceof Error ? err.message : String(err)
    };

    return 'handled';
  }

  const webRoot = root ? path.join(packageRoot, root) : packageRoot;
  const fullPath = safePath(webRoot, resourcePath);

  if (!fullPath) {
    ctx.status = 403;
    ctx.body = {
      code: 403,
      message: translate('http.invalidPath'),
      data: null
    };

    return 'handled';
  }

  if (!existsSync(fullPath)) {
    return 'miss';
  }

  try {
    const file = await fs.promises.readFile(fullPath);
    const mimeType = mime.lookup(fullPath) || 'application/octet-stream';

    ctx.set('Content-Type', mimeType);
    ctx.body = file;
    ctx.status = 200;

    return 'handled';
  } catch (err) {
    const handled = await dispatchHttpError({
      ctx,
      error: err,
      appName,
      path: ctx.path,
      method: ctx.method,
      kind: 'web'
    });

    if (handled) {
      return 'handled';
    }

    ctx.status = 500;
    ctx.body = {
      code: 500,
      message: appName === 'main' ? translate('http.resourceFailed') : translate('http.appResourceFailed', { app: appName }),
      error: err instanceof Error ? err.message : String(err)
    };

    return 'handled';
  }
};

router.get('/', async ctx => {
  if (await serveCoreFrontend(ctx)) {
    return;
  }

  ctx.status = 503;
  ctx.body = {
    code: 503,
    message: translate('http.frontendMissing'),
    data: null
  };
});

router.get('assets/{*path}', async ctx => {
  const resourcePath = `assets/${String(ctx.params?.path ?? '')}`;

  if (await serveCoreFrontend(ctx, resourcePath)) {
    return;
  }

  ctx.status = 404;
});

router.get('api/console/state', consoleApi);
router.get('api/console/assets/:id', consoleApi);
router.post('api/console/hooks/:hookId', consoleApi);
router.post('api/console/:action', consoleApi);

const panelSession: KoaRouter.IMiddleware = async (ctx, next) => {
  ctx.set('Cache-Control', 'no-store');
  try {
    requireAdmin(ctx.get('Authorization'));
  } catch (error) {
    if (!(error instanceof ConsoleError)) throw error;
    ctx.status = error.status;
    ctx.body = { code: error.status, message: error.message, data: null };
    return;
  }
  await next();
};

router.get('api/online', panelSession, ctx => {
  ctx.status = 200;
  ctx.body = {
    code: 200,
    message: translate('http.online'),
    data: {
      port: process.env._port ? Number(process.env._port) : null,
      serverPort: process.env._serverPort ? Number(process.env._serverPort) : null
    }
  };
});

router.get('api/runtime/apps', panelSession, ctx => {
  const status = String(ctx.query?.status ?? '').trim() as RuntimeAppStatus | '';
  const data = listRuntimeApps().filter(item => {
    if (!status) {
      return true;
    }

    return item.status === status;
  });

  ctx.status = 200;
  ctx.body = {
    code: 200,
    message: translate('http.apps'),
    data
  };
});

router.get('api/runtime/apps/:app', panelSession, ctx => {
  const appName = ctx.params.app;
  const runtimeApp = getRuntimeApp(appName);

  if (!runtimeApp) {
    ctx.status = 404;
    ctx.body = {
      code: 404,
      message: translate('http.appMissing'),
      data: null
    };

    return;
  }

  ctx.status = 200;
  ctx.body = {
    code: 200,
    message: translate('http.app'),
    data: toRuntimeAppSnapshot(runtimeApp)
  };
});

router.use(async (ctx, next) => {
  if (isNamespacedHtmlRequest(ctx)) {
    await next();

    return;
  }

  const handled = await dispatchRegisteredKoaRouters(ctx);

  if (handled) {
    return;
  }

  await next();
});

const handleMainAppRequest = async (ctx: KoaRouter.RouterContext) => {
  if (needsTrailingSlashRedirect(getOriginalPathname(ctx), '/app')) {
    ctx.redirect('/app/');

    return;
  }

  if (!process.env.input) {
    ctx.status = 400;
    ctx.body = {
      code: 400,
      message: translate('http.entryMissing'),
      data: null
    };

    return;
  }

  const rootPath = process.cwd();
  const apiPath = '/app/api';

  if (matchApiBasePath(ctx.path, apiPath)) {
    const runtimeApp = denyRuntimeAppAccess(ctx, 'main', 'httpApi');

    if (!runtimeApp) {
      return;
    }

    const mainPath = join(rootPath, process.env.input);

    if (!existsSync(mainPath)) {
      ctx.status = 400;
      ctx.body = {
        code: 400,
        message: translate('http.entryNotFound'),
        data: 'existsSync input'
      };

      return;
    }
    const mainDir = dirname(mainPath);

    try {
      const routeBase = join(mainDir, 'route');
      const dir = safePath(routeBase, ctx.path?.replace(apiPath, '/api') || '');

      if (!dir) {
        ctx.status = 403;
        ctx.body = {
          code: 403,
          message: translate('http.invalidPath'),
          data: null
        };

        return;
      }

      if (existsSync(dir) && fs.statSync(dir).isFile()) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: translate('http.apiNotFound', { path: ctx.path }),
          data: 'route path is file not directory'
        };

        return;
      }

      const modulePath = getModuelFile(dir);

      if (!modulePath) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: translate('http.apiNotFound', { path: ctx.path }),
          data: 'existsSync modulePath'
        };

        return;
      }

      const apiModule = await import(`file://${modulePath}`);
      const handler = apiModule[ctx.method];

      if (!handler || typeof handler !== 'function') {
        ctx.status = 405;

        return;
      }

      const middlewares = await collectMiddlewares(modulePath);

      await runMiddlewares(middlewares, ctx, handler);
    } catch (err) {
      const handled = await dispatchHttpError({
        ctx,
        error: err,
        appName: 'main',
        path: ctx.path,
        method: ctx.method,
        kind: 'api'
      });

      if (handled) {
        return;
      }

      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: translate('http.apiFailed'),
        error: err instanceof Error ? err.message : String(err)
      };
    }

    return;
  }

  if (ctx.method !== 'GET') {
    ctx.status = 405;

    return;
  }

  const runtimeApp = getRuntimeApp('main');
  const resourcePath = formatPath(ctx.params?.path);

  if (!runtimeApp?.enabled || runtimeApp.status !== 'ready') {
    denyRuntimeAppAccess(ctx, 'main', 'web');

    return;
  }

  if (hasRuntimeAppCapability('main', 'web')) {
    const staticResult = await serveStaticResource(ctx, 'main', runtimeApp.rootDir, resourcePath);

    if (staticResult === 'handled') {
      return;
    }
  }

  if (await dispatchAppKoaRouters(ctx, 'main')) {
    return;
  }

  if (!hasRuntimeAppCapability('main', 'web')) {
    denyRuntimeAppAccess(ctx, 'main', 'web');

    return;
  }

  ctx.status = 404;
  ctx.body = {
    code: 404,
    message: translate('http.resourceNotFound'),
    data: null
  };
};

router.all('app', handleMainAppRequest);
router.all('app/', handleMainAppRequest);
router.all('app/{*path}', handleMainAppRequest);

const handlePluginAppRequest = async (ctx: KoaRouter.RouterContext) => {
  const appName = ctx.params.app;

  if (!isValidPackageName(appName)) {
    ctx.status = 400;
    ctx.body = {
      code: 400,
      message: translate('http.invalidApp'),
      data: null
    };

    return;
  }

  if (needsTrailingSlashRedirect(getOriginalPathname(ctx), `/apps/${appName}`)) {
    ctx.redirect(`/apps/${appName}/`);

    return;
  }

  const apiPath = `/apps/${appName}/api`;

  if (matchApiBasePath(ctx.path, apiPath)) {
    const runtimeApp = denyRuntimeAppAccess(ctx, appName, 'httpApi');

    if (!runtimeApp) {
      return;
    }

    try {
      const routeBase = join(runtimeApp.rootDir, 'route');
      const dir = safePath(routeBase, 'api' + ctx.path.slice(apiPath.length));

      if (!dir) {
        ctx.status = 403;
        ctx.body = {
          code: 403,
          message: translate('http.invalidPath'),
          data: null
        };

        return;
      }

      if (existsSync(dir) && fs.statSync(dir).isFile()) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: translate('http.routeNotFound', { path: ctx.path }),
          data: 'route path is file not directory'
        };

        return;
      }

      const modulePath = getModuelFile(dir);

      if (!modulePath) {
        ctx.status = 404;
        ctx.body = {
          code: 404,
          message: translate('http.apiNotFound', { path: ctx.path }),
          data: 'existsSync modulePath'
        };

        return;
      }

      const generation = getAppGeneration(appName);
      const apiModule = await importAppFile(modulePath, generation);
      const handler = apiModule[ctx.method];

      if (!handler || typeof handler !== 'function') {
        ctx.status = 405;

        return;
      }

      const middlewares = await collectMiddlewares(modulePath, generation);

      await runMiddlewares(middlewares, ctx, handler);
    } catch (err) {
      const handled = await dispatchHttpError({
        ctx,
        error: err,
        appName,
        path: ctx.path,
        method: ctx.method,
        kind: 'api'
      });

      if (handled) {
        return;
      }

      logger.warn({
        code: ResultCode.Fail,
        message: `Error request ${ctx.path}:`,
        data: err instanceof Error ? err.message : String(err)
      });
      ctx.status = 500;
      ctx.body = {
        code: 500,
        message: translate('http.apiFailed'),
        error: err instanceof Error ? err.message : String(err)
      };
    }

    return;
  }

  if (ctx.method !== 'GET') {
    ctx.status = 405;

    return;
  }

  const runtimeApp = getRuntimeApp(appName);
  const resourcePath = formatPath(ctx.params?.path);

  if (!runtimeApp?.enabled || runtimeApp.status !== 'ready') {
    denyRuntimeAppAccess(ctx, appName, 'web');

    return;
  }

  if (hasRuntimeAppCapability(appName, 'web')) {
    const staticResult = await serveStaticResource(ctx, appName, runtimeApp.rootDir, resourcePath);

    if (staticResult === 'handled') {
      return;
    }
  }

  if (await dispatchAppKoaRouters(ctx, appName)) {
    return;
  }

  if (!hasRuntimeAppCapability(appName, 'web')) {
    denyRuntimeAppAccess(ctx, appName, 'web');

    return;
  }

  ctx.status = 404;
  ctx.body = {
    code: 404,
    message: translate('http.appResourceNotFound', { resource: resourcePath, app: appName }),
    data: null
  };
};

router.all('apps/:app', handlePluginAppRequest);
router.all('apps/:app/', handlePluginAppRequest);
router.all('apps/:app/{*path}', handlePluginAppRequest);

export { router as default };

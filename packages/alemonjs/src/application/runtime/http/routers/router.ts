import { isModuleNamespaceObject } from 'node:util/types';
import {
  checkSessionScope,
  resumeCookie,
  requireLogin,
  memberWebAccess,
  panelGrant,
  panelRouteAllowed,
  appsCookie,
  requireAdmin,
  verifyAppAccess,
  attachPanelSession
} from '../../console/auth.js';
import { ConsoleError, hash } from '../../console/storage.js';
import { healthStatus, probe, safeMode } from '../../health.js';
import { metrics } from '../../console/metrics.js';
import { consoleApi } from '../../console/api.js';
import { getAppGeneration, importApiFile, retainGeneration } from '../../load-modules/app-import.js';
import { translate } from '../../../../common/i18n.js';
import KoaRouter from 'koa-router';
import fs, { existsSync } from 'fs';
import path, { join, dirname } from 'path';
import { fileURLToPath } from 'node:url';
import mime from 'mime-types';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { formatPath, safePath, isValidPackageName } from './utils';
import { bindApiLoader } from '../../../api-router/index.js';
import { defaultApiRouter } from '../../api-router.js';
import { ResultCode } from '../../../../common/index.js';
import {
  type RuntimeAppRecord,
  RuntimeAppStatus,
  updateRuntimeAppCapabilities,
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
      const quality = source.length <= 96 * 1024 ? 10 : 7;
      const result = encoding === 'br' ? await brotli(source, { params: { [constants.BROTLI_PARAM_QUALITY]: quality } }) : await compressGzip(source);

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

  if (capability === 'httpApi' && runtimeApp.status === 'ready' && !runtimeApp.capabilities.httpApi && runtimeApp.mainPath) {
    const api = getChildrenApp(appName)?.register?.apiRouter ?? defaultApiRouter(runtimeApp, runtimeApp.mainPath);

    if (api.available) {
      updateRuntimeAppCapabilities(appName, { httpApi: true });
    }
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

// Koa pipes a returned body only after the middleware stack has unwound.
// Manual responses (including SSE) can also outlive their handler.
function releaseAfterResponse(ctx: KoaRouter.RouterContext, release?: () => void) {
  if (!release) {
    return;
  }
  const res = ctx.res;

  if (!res || res.destroyed || res.writableFinished || res.closed || typeof res.once !== 'function') {
    release();

    return;
  }
  const done = () => {
    res.off('finish', done);
    res.off('close', done);
    res.off('error', done);
    release();
  };

  res.once('finish', done);
  res.once('close', done);
  res.once('error', done);
}

const dispatchAppKoaRouters = async (ctx: KoaRouter.RouterContext, appName: string) => {
  const runtimeApp = getRuntimeApp(appName);

  if (!runtimeApp || !runtimeApp.enabled || runtimeApp.status !== 'ready' || !hasRuntimeAppCapability(appName, 'httpApi')) {
    return false;
  }

  const routers = getRuntimeAppRouters(appName);
  const aliasBases = appName === 'main' ? ['/app'] : [`/apps/${appName}`];

  for (const koaRouter of routers) {
    if (koaRouter.stack?.some(layer => layer.name === 'alemonjs.public-webhook')) continue;
    for (const basePath of aliasBases) {
      const rewrittenPath = matchBasePath(ctx.path, basePath);

      if (!rewrittenPath) {
        continue;
      }

      const digest = appSessions.get(ctx);
      if (digest) {
        if (!panelRouteAllowed(digest, appName, koaRouter, ctx.method + ' ' + rewrittenPath)) continue;
        const generation = getAppGeneration(appName);
        attachPanelSession(ctx, digest, appName, () => {
          const app = getRuntimeApp(appName);
          return app === runtimeApp && app.enabled && app.status === 'ready' && generation === getAppGeneration(appName);
        });
      }
      const release = retainGeneration(getAppGeneration(appName));
      let ownsResponse = true;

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
          ownsResponse = false;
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
      } finally {
        if (ownsResponse) {
          releaseAfterResponse(ctx, release);
        } else {
          release?.();
        }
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

// Only a dedicated, explicitly named POST router can authenticate its own webhook.
// Never run a plugin's normal API router before the session guard.
router.post('api/:namespace/hooks/:hookId', async ctx => {
  ctx.set('Cache-Control', 'no-store');
  ctx.set('X-Content-Type-Options', 'nosniff');
  const { namespace } = ctx.params;
  ctx.status = 403;
  if (safeMode() || !/^~?[a-z0-9][a-z0-9_-]{0,63}$/.test(namespace)) return;
  // The short URL belongs only to alemonjs-<name>. A bare package uses ~<name>.
  // Never let another installed package inherit a disabled plugin's bearer tokens.
  const name = namespace.startsWith('~') ? namespace.slice(1) : `alemonjs-${namespace}`;
  const app = getRuntimeApp(name);
  if (!app?.enabled || app.status !== 'ready' || !hasRuntimeAppCapability(name, 'httpApi')) return;
  const path = `/api/${namespace}/hooks/:hookId`;
  const candidates = getRuntimeAppRouters(name).filter(router => {
    if (router.stack?.length !== 1) return false;
    const [layer] = router.stack;
    return layer.name === 'alemonjs.public-webhook' && layer.path === path && layer.methods.length === 1 && layer.methods[0] === 'POST';
  });
  if (candidates.length !== 1) return;
  const [router] = candidates;
  const release = retainGeneration(getAppGeneration(name));
  try {
    await router.routes()(ctx, async () => {});
  } finally {
    releaseAfterResponse(ctx, release);
  }
});

const appSessions = new WeakMap<object, string>();
for (const name of ['live', 'ready']) {
  router.get('health/' + name, ctx => {
    const ok = probe(name === 'ready');
    ctx.set('Cache-Control', 'no-store');
    ctx.status = ok ? 200 : 503;
    ctx.body = { ok };
  });
}
const loginPaths = new Set(['/api/console/auth-options', '/api/console/auth-code', '/api/console/auth-login', '/api/console/auth-restore']);

// A method-bearing catch-all also matches unknown URLs, which koa-router skips
// when only router.use() middleware matches. Register new routes below this guard.
router.all('{*guardPath}', async (ctx, next) => {
  if (ctx.method === 'POST' && loginPaths.has(ctx.path)) {
    return next();
  }

  ctx.set('Cache-Control', 'no-store');
  try {
    if (/^\/apps?(?:\/|$)/i.test(ctx.path)) {
      const site = ctx.get('Sec-Fetch-Site');
      const origin = ctx.get('Origin');
      const sameOrigin = site === 'same-origin' || ((!site || site === 'none') && (!origin || origin === `${ctx.protocol}://${ctx.host}`));
      const cookie = sameOrigin ? ctx.cookies.get(appsCookie(ctx.req.socket.localPort), { signed: false }) : undefined;

      const digest = verifyAppAccess(ctx.get('Authorization'), cookie);
      checkSessionScope(digest, ctx.get('X-ALX-Session-Scope'));
      appSessions.set(ctx, digest);
    } else {
      if (ctx.method === 'POST' && ['/api/console/auth-session', '/api/console/auth-logout'].includes(ctx.path)) requireLogin(ctx.get('Authorization'));
      else requireAdmin(ctx.get('Authorization'));
      const secret = ctx.cookies.get(resumeCookie(ctx.req.socket.localPort), { signed: false });
      checkSessionScope(hash(ctx.get('Authorization')), ctx.get('X-ALX-Session-Scope'), ctx.path.startsWith('/api/') ? { secret } : undefined);
    }
  } catch (error) {
    if (!(error instanceof ConsoleError)) throw error;
    ctx.status = error.status;
    ctx.body = { code: error.status, message: error.message, data: null };

    return;
  }
  await next();
});

router.get('health/status', ctx => {
  ctx.body = healthStatus();
});
router.get('health/metrics', ctx => {
  ctx.body = metrics();
});
router.get('api/system/state', consoleApi);
router.post('api/system/:action', consoleApi);
// Legacy system clients share the same allowlist.
router.get('api/console/state', consoleApi);
router.post('api/console/:action', consoleApi);

router.get('api/online', ctx => {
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

router.get('api/runtime/apps', ctx => {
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

router.get('api/runtime/apps/:app', ctx => {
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
  const digest = appSessions.get(ctx);
  if (digest && panelGrant(digest)) {
    const path = ctx.path.match(/^\/apps\/([^/]+)(?:\/(.*))?$/);
    if (path && ['GET', 'HEAD'].includes(ctx.method) && memberWebAccess(digest, path[1]) && !/^api(?:\/|$)/i.test(path[2] || '')) {
      const app = getRuntimeApp(path[1]);
      if (path[2] === undefined) {
        ctx.redirect(ctx.path + '/');
        return;
      }
      if (app && (await serveStaticResource(ctx, app.name, app.rootDir, formatPath(path[2]))) === 'handled') return;
    }
    if (!(await dispatchRegisteredKoaRouters(ctx))) {
      ctx.status = 403;
      ctx.body = { code: 403, message: '未授权此应用或接口', data: null };
    }
    return;
  }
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

// A mounted app has one loader. Never capture ctx or a request's release function here.
const apiLoaders = new WeakMap<object, ReturnType<typeof createAppLoader>>();

function createAppLoader(record: RuntimeAppRecord, app: ReturnType<typeof getChildrenApp>, generation?: string) {
  const appName = record.name;
  const active = () => {
    const current = getRuntimeApp(appName);

    return current === record && current.enabled && current.status === 'ready' && getChildrenApp(appName) === app && getAppGeneration(appName) === generation;
  };
  const checkActive = () => {
    if (!active()) {
      throw new Error('API application generation changed');
    }
  };
  // The snapshot still validates each logical path and its real target on
  // every dispatch. Cache only successful ESM namespaces within this mount.
  // A cached promise could retain the initiating request's async context.
  let modules: Map<string, Record<string, unknown>>;
  const load = bindApiLoader((path, real, moduleCache) => {
    checkActive();
    // A Node resolve hook may map the same file to a different URL on every
    // request. Reuse is safe only when the application opts into stable URLs.
    if (!moduleCache || !real || real !== path) {
      return importApiFile(path, generation, real);
    }
    modules ??= new Map();
    const cached = modules.get(real);

    if (cached) {
      return Promise.resolve(cached);
    }

    return importApiFile(path, generation, real).then(namespace => {
      if (isModuleNamespaceObject(namespace) && !modules.has(real)) {
        if (modules.size >= 128) {
          modules.delete(modules.keys().next().value);
        }
        modules.set(real, namespace);
      }

      return namespace;
    });
  });

  return { record, generation, active, checkActive, load };
}

// Authentication, application readiness and explicit Koa routes are checked before this fallback.
async function dispatchFileApi(ctx: KoaRouter.RouterContext, record: RuntimeAppRecord, entry: string, prefix: string) {
  const appName = record.name;
  const app = getChildrenApp(appName);
  const generation = getAppGeneration(appName);
  let loader = app && apiLoaders.get(app);

  if (!loader || loader.record !== record || loader.generation !== generation) {
    loader = createAppLoader(record, app, generation);
    if (app) {
      apiLoaders.set(app, loader);
    }
  }
  const { active, checkActive, load } = loader;
  const release = retainGeneration(generation);

  try {
    const api = app?.register?.apiRouter ?? defaultApiRouter(record, entry);
    const result = await api.dispatch(ctx, ctx.path.slice(prefix.length), load, checkActive);

    if (result.status === 200 || ctx.headerSent) {
      return;
    }
    ctx.status = result.status;
    if (result.status === 503) {
      ctx.body = { code: 503, message: translate('http.appUnavailable'), data: null };
    } else if (result.status === 403) {
      ctx.body = { code: 403, message: translate('http.invalidPath'), data: null };
    } else if (result.status === 404) {
      const directFile = result.reason === 'file';

      ctx.body = {
        code: 404,
        message: translate(directFile && appName !== 'main' ? 'http.routeNotFound' : 'http.apiNotFound', { path: ctx.path }),
        data: directFile ? 'route path is file not directory' : 'existsSync modulePath'
      };
    }
  } catch (err) {
    if (!active()) {
      // Never send an old request to the replacement app's error hook.
      if (!ctx.headerSent) {
        ctx.status = getRuntimeApp(appName)?.status === 'disposed' ? 410 : 503;
        ctx.body = { code: ctx.status, message: translate('http.appUnavailable'), data: null };
      }

      return;
    }
    if (await dispatchHttpError({ ctx, error: err, appName, path: ctx.path, method: ctx.method, kind: 'api' })) {
      return;
    }
    const error = err instanceof Error ? err.message : String(err);

    if (appName !== 'main') {
      logger.warn({ code: ResultCode.Fail, message: `Error request ${ctx.path}:`, data: error });
    }
    ctx.status = 500;
    ctx.body = { code: 500, message: translate('http.apiFailed'), error };
  } finally {
    releaseAfterResponse(ctx, release);
  }
}

const handleMainAppRequest = async (ctx: KoaRouter.RouterContext) => {
  if (needsTrailingSlashRedirect(getOriginalPathname(ctx), '/app')) {
    ctx.redirect('/app/');

    return;
  }

  const apiPath = '/app/api';
  const isApi = matchApiBasePath(ctx.path, apiPath);
  const input = process.env.input;
  const mainPath = (isApi && getRuntimeApp('main')?.mainPath) || (input && path.resolve(input));

  if (!mainPath) {
    ctx.status = 400;
    ctx.body = {
      code: 400,
      message: translate('http.entryMissing'),
      data: null
    };

    return;
  }

  if (isApi) {
    const runtimeApp = denyRuntimeAppAccess(ctx, 'main', 'httpApi');

    if (!runtimeApp) {
      return;
    }

    if (!existsSync(mainPath)) {
      ctx.status = 400;
      ctx.body = {
        code: 400,
        message: translate('http.entryNotFound'),
        data: 'existsSync input'
      };

      return;
    }

    return dispatchFileApi(ctx, runtimeApp, mainPath, apiPath);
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

    return dispatchFileApi(ctx, runtimeApp, runtimeApp.mainPath || join(runtimeApp.rootDir, 'index.js'), apiPath);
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

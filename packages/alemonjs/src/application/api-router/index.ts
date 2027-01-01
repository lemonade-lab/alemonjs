import type KoaRouter from 'koa-router';
import { captureApiFiles } from './snapshot.js';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveApiEntry, resolveApiFiles, type MiddlewareCache, type ApiProbes, hasApiFiles, type ApiRouterOptions } from './discovery.js';

type Loader = (path: string) => Promise<Record<string, any>>;
type Middleware = (ctx: KoaRouter.RouterContext, next: () => Promise<void>) => Promise<void>;

export async function loadMiddlewares(paths: readonly string[], load: Loader, canLoad?: (path: string) => boolean, checkActive?: () => void) {
  const middlewares: Middleware[] = [];

  // Preserve the legacy import order (leaf first) and call order (outer first).
  for (let i = paths.length - 1; i >= 0; i--) {
    if (canLoad && !canLoad(paths[i])) {
      break;
    }
    const namespace = await load(paths[i]);

    // Custom loaders may expose getters. Check ownership before reading them.
    checkActive?.();
    const mw = namespace.default;

    if (typeof mw === 'function') {
      middlewares.unshift(mw);
    }
  }

  return middlewares;
}

// A Promise subclass makes await use .then(), so we can distinguish a caught
// downstream error from a rejected next() that the caller never observed.
class NextTask extends Promise<void> {
  static get [Symbol.species]() {
    return Promise;
  }
}

export async function runMiddlewares(
  middlewares: Middleware[],
  ctx: KoaRouter.RouterContext,
  handler: (ctx: KoaRouter.RouterContext) => Promise<void>,
  checkActive?: () => void,
  canEnter?: () => boolean
) {
  async function dispatch(index: number): Promise<void> {
    checkActive?.();
    if (canEnter && !canEnter()) {
      return;
    }
    if (index === middlewares.length) {
      await handler(ctx);

      return;
    }

    let closed = false;
    let observed = false;
    let task: NextTask | undefined;
    let drained: Promise<void> | undefined;

    function next(): Promise<void> {
      if (closed) {
        return Promise.resolve();
      }
      if (task !== undefined) {
        return task;
      }
      let start!: (result: Promise<void>) => void;
      const pending = new NextTask(resolve => {
        start = resolve;
      });

      // Attach a sink immediately, including when the outer middleware is slow.
      drained = pending.catch(() => {});
      const then = pending.then.bind(pending);

      pending.then = (success, failure) => {
        observed = true;

        return then(success, failure);
      };
      task = pending;
      // Keep legacy synchronous entry for normal chains, yielding at bounded intervals.
      const following = index + 1;

      start(following % 64 === 0 ? Promise.resolve().then(() => dispatch(following)) : dispatch(following));

      return pending;
    }

    try {
      await middlewares[index](ctx, next);
    } catch (error) {
      closed = true;
      await drained;
      throw error;
    } finally {
      closed = true;
    }
    if (task !== undefined) {
      if (observed) {
        await drained;
      } else {
        await task;
      }
    }
  }

  await dispatch(0);
}

// The framework loader can import the exact target just checked by the snapshot.
// Third-party loaders still get one argument, the original logical path.
type TargetLoader = (path: string, real?: string, moduleCache?: boolean) => ReturnType<Loader>;
const resolved = new WeakMap<Loader, TargetLoader>();

export function bindApiLoader(load: TargetLoader): Loader {
  const logical: Loader = path => load(path);

  resolved.set(logical, load);

  return logical;
}

const loadFile = bindApiLoader((path, real) => import(pathToFileURL(real ?? path).href));

export function createApiRouter(input: string | URL, options: ApiRouterOptions = {}) {
  const entry = resolveApiEntry(input);
  const cache: MiddlewareCache | undefined = options.cache === false ? undefined : new Map();

  return {
    apiRouter: {
      entryDir: dirname(entry),
      clearCache() {
        cache?.clear();
      },
      get available() {
        return hasApiFiles(entry);
      },
      async dispatch(ctx: KoaRouter.RouterContext, pathname: string, load: Loader = loadFile, checkActive?: () => void) {
        const probes: ApiProbes = { higher: [], absent: [] };
        const match = resolveApiFiles(entry, pathname, options, cache, probes);

        if (match.status !== 200) {
          return match;
        }
        const snapshot = captureApiFiles(match, probes, options);

        if ('status' in snapshot) {
          return snapshot;
        }
        let aborted: ReturnType<typeof snapshot.validate>;
        let file = match.modulePath;
        const loadTarget = resolved.get(load);
        const read = async (path: string) => {
          file = path;

          const namespace = await (loadTarget ? loadTarget(path, snapshot.real(path), options.moduleCache === true) : load(path));

          aborted = snapshot.validateModule(path, namespace);
          if (aborted) {
            throw new Error('API module revision changed');
          }

          return namespace;
        };
        // Third-party loaders can return arbitrary objects with executable
        // getters. Recheck the logical file after awaiting the loader.
        const beforeExport = loadTarget
          ? checkActive
          : () => {
              checkActive?.();
              aborted = snapshot.policyChanged() ? { status: 503, reason: 'changed' } : snapshot.validateFile(file);
              if (aborted) {
                throw new Error('API file changed before export access');
              }
            };
        let handler;
        let middlewares: Middleware[];

        try {
          const namespace = await read(file);

          // Koa exposes method through a getter. It can run user code
          // between the mount check and a third-party export accessor.
          checkActive?.();
          const method = ctx.method;

          if (!loadTarget) {
            beforeExport?.();
          }
          handler = namespace[method];
          if (typeof handler !== 'function') {
            return snapshot.validate() ?? ({ status: 405 } as const);
          }
          middlewares = await loadMiddlewares(
            match.middlewarePaths,
            read,
            path => {
              checkActive?.();
              aborted = snapshot.policyChanged() ? { status: 503, reason: 'changed' } : snapshot.validateFile(path);

              return !aborted;
            },
            beforeExport
          );
          if (aborted) {
            return aborted;
          }
        } catch (error) {
          if (aborted) {
            return aborted;
          }
          if (snapshot.vanished(error, file)) {
            return snapshot.disappeared(file);
          }
          throw error;
        }
        await runMiddlewares(middlewares, ctx, handler, checkActive, () => {
          aborted = snapshot.validate();

          return !aborted;
        });

        return aborted ?? ({ status: 200 } as const);
      }
    }
  };
}

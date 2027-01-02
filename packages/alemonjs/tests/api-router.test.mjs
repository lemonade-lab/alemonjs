import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import Koa from 'koa';
import { getRuntimeApp, loadChildren, shutdownLogger } from 'alemonjs';
import { createApiRouter, discoverApiFiles } from 'alemonjs/router';
import { createTestApp } from 'alemonjs/testing';
import router from '../lib/application/runtime/http/routers/router.js';
import { consoleSession } from './console-session.mjs';

after(() => shutdownLogger());

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'api router #'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const put = async (name, code = '') => {
    const file = join(root, name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, code);
    return file;
  };
  await put('package.json', '{"type":"module"}');
  const entry = await put('index.js');
  return { entry, put };
}

test('discovery only probes the requested path and keeps legacy extension priority', async t => {
  const { entry, put } = await fixture(t);
  assert.equal(createApiRouter(entry).apiRouter.available, false);
  assert.equal(discoverApiFiles(entry, '/missing').status, 404);
  for (const invalid of ['/../other', '/./item', '/..\\other', '/C:/other', '/\\\\host\\share', '/item\0.js']) {
    assert.equal(discoverApiFiles(entry, invalid).status, 403);
    const { apiRouter } = createApiRouter(entry);
    const result = await apiRouter.dispatch({ method: 'GET' }, invalid, () => assert.fail('invalid paths must not reach loaders'));
    assert.equal(result.status, 403);
  }
  const api = pathToFileURL(entry);
  api.searchParams.set('generation', '42');
  const paths = [];
  for (const suffix of ['.js', '.jsx', '.mjs', '.cjs', '/index.js', '/index.jsx', '/index.mjs', '/index.cjs', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
    paths.push(await put('route/api/item' + suffix, "throw Error('discovery must not import')"));
  }
  for (const path of paths) {
    assert.equal(discoverApiFiles(api, '/item').modulePath, path);
    await rm(path);
  }
  assert.equal(discoverApiFiles(api.href, 'item').status, 404);
});

test('explicit API discovery works with a file URL and no HTTP host', async t => {
  const { entry, put } = await fixture(t);
  const file = await put('route/api/example.js', "export function GET(ctx) { ctx.body='hello' }");
  const { apiRouter } = createApiRouter(pathToFileURL(entry));
  const ctx = { method: 'GET' };
  assert.equal((await apiRouter.dispatch(ctx, '/example')).status, 200);
  assert.equal(ctx.body, 'hello');
  await rm(file);
  assert.equal((await apiRouter.dispatch(ctx, '/example')).status, 404);
});

let session;
for (const [name, mode] of [
  ['main', 'auto'],
  ['api-legacy', 'auto'],
  ['api-with-register', 'koa'],
  ['api-explicit', 'manual']
]) {
  test(name + ' HTTP discovery, access, methods, middleware, errors and fallthrough', async t => {
    const { entry, put } = await fixture(t);
    const app = createTestApp();
    const original = process.env.input;
    t.after(async () => {
      if (original === undefined) delete process.env.input;
      else process.env.input = original;
      await app.dispose();
    });
    if (name === 'main') process.env.input = entry;
    const base = name === 'main' ? '/app/api' : '/apps/' + name + '/api';
    await put(
      'index.js',
      `
      import { defineChildren } from '${import.meta.resolve('alemonjs')}';
      import { createApiRouter } from '${import.meta.resolve('alemonjs/router')}';
      import Router from '${import.meta.resolve('@koa/router')}';
      const koaRouter=new Router();
      koaRouter.get('/api/priority', ctx=>{ctx.body='explicit'});
      koaRouter.get('/api/explicit/:id', ctx=>{
        if (ctx.params.id === 'error') throw Error('handled');
        ctx.body = ctx.params.id;
      });
      export default defineChildren({
        ${
          mode === 'manual'
            ? 'register:()=>({...createApiRouter(new URL("./other/index.js",import.meta.url)),koaRouter}),'
            : mode === 'koa'
            ? 'register:()=>({koaRouter}),'
            : ''
        }
        onHttpError({ctx,kind,appName,error}) {
          if (error.message!=='handled') return false;
          ctx.status=409;
          ctx.body=appName+'-'+kind;
          return 'handled';
        }
      });
    `
    );
    const routeFile = (path, content) => put((mode === 'manual' ? 'other/' : '') + path, content);
    for (const [dir, label] of [
      ['route', 'outer'],
      ['route/api', 'api'],
      ['route/api/user', 'user']
    ]) {
      await routeFile(
        dir + '/_middleware.js',
        `export default async (ctx,next)=>{
        ctx.state.order=(ctx.state.order||'')+'${label}/';
        if(ctx.query.stop) {ctx.status=418;ctx.body=ctx.state.order;return}
        if(ctx.query.detached) {next();next();return}
        await next();
      }`
      );
    }
    await routeFile('route/api/index.js', "export const GET=ctx=>{ctx.body='root'}");
    await routeFile(
      'route/api/user/index.js',
      "export const GET=ctx=>{ctx.body=ctx.state.order+'GET'};export const POST=ctx=>{ctx.status=201;ctx.body='POST'}"
    );
    await routeFile('route/api/priority.js', "export const GET=ctx=>{ctx.body='file'}");
    await routeFile('route/api/problem.js', 'export const GET=ctx=>{throw Error(ctx.query.reason)}');
    await app.run(() => loadChildren(entry, name));
    assert.equal(
      app.run(() => getRuntimeApp(name).capabilities.httpApi),
      true
    );
    const routes = router.routes();
    const server = new Koa().use((ctx, next) => app.run(() => routes(ctx, next))).listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const token = (session ??= await consoleSession());
    const url = 'http://127.0.0.1:' + server.address().port + base;
    const request = (path, method = 'GET') => fetch(url + path, { method, headers: { Authorization: 'Bearer ' + token } });
    assert.equal((await fetch(url + '/user')).status, 401);
    assert.equal(await (await request('')).text(), 'root');
    if (name === 'main') delete process.env.input;
    assert.equal(await (await request('/user/?q=1')).text(), 'outer/api/user/GET');
    assert.equal((await request('/user', 'POST')).status, 201);
    assert.equal((await request('/user', 'DELETE')).status, 405);
    assert.equal((await request('/user?stop=1')).status, 418);
    assert.equal((await request('/missing')).status, 404);
    assert.equal((await request('/priority.js')).status, 404);
    assert.equal(await (await request('/priority')).text(), mode === 'auto' ? 'file' : 'explicit');
    if (mode !== 'auto') {
      assert.equal(await (await request('/explicit/a%20b')).text(), 'a b');
      const head = await request('/explicit/item', 'HEAD');
      assert.equal(head.status, 200);
      assert.equal(await head.text(), '');
      const failure = await request('/explicit/error');
      assert.equal(failure.status, 409);
      assert.equal(await failure.text(), name + '-koa-router');
    }
    const detached = await request('/problem?reason=handled&detached=1');
    assert.equal(detached.status, 409);
    assert.equal(await detached.text(), name + '-api');
    const error = await request('/problem?reason=handled');
    assert.equal(error.status, 409);
    assert.equal(await error.text(), name + '-api');
    assert.equal((await request('/problem?reason=unexpected')).status, 500);
    await routeFile('route/api/added.mjs', "export const GET=ctx=>{ctx.body='new'}");
    assert.equal(await (await request('/added')).text(), 'new');
  });
}

test('root sibling retains priority and inherits the API boundary, even when added after startup', async t => {
  const { entry, put } = await fixture(t);
  const { apiRouter } = createApiRouter(entry);
  const sibling = await put('route/api.mjs', "export const GET=ctx=>ctx.body='sibling'");
  assert.equal(apiRouter.available, true);
  await put('route/api/index.js', "export const GET=ctx=>ctx.body='index'");
  const parent = await put('route/_middleware.js', 'export default async(ctx,next)=>{ctx.parent=true;await next()}');
  const inner = await put('route/api/_middleware.js', "export default async(ctx,next)=>{if(ctx.allow)await next();else ctx.body='blocked'}");
  for (const path of ['/', '']) {
    const result = discoverApiFiles(entry, path);
    assert.equal(result.modulePath, sibling);
    assert.deepEqual(result.middlewarePaths.slice(-2), [parent, inner]);
    const ctx = { method: 'GET' };
    await apiRouter.dispatch(ctx, path);
    assert.equal(ctx.body, 'blocked');
    assert.equal(ctx.parent, true);
    const allowed = { method: 'GET', allow: true };
    await createApiRouter(entry, { middlewareBoundary: 'api' }).apiRouter.dispatch(allowed, path);
    assert.equal(allowed.body, 'sibling');
    assert.equal(allowed.parent, undefined);
  }
});

test('next is single use, waits for detached work and preserves handled errors', async () => {
  const { runMiddlewares } = await import('../lib/application/api-router/index.js');
  let later;
  let calls = 0;
  const handler = async () => {
    await new Promise(resolve => setImmediate(resolve));
    calls++;
  };
  await runMiddlewares(
    [
      async (_, next) => {
        next();
        next();
      },
      async (_, next) => {
        await Promise.all([next(), next()]);
        await next();
      }
    ],
    {},
    handler
  );
  assert.equal(calls, 1);
  await runMiddlewares(
    [
      async (_, next) => {
        later = next;
      }
    ],
    {},
    handler
  );
  await later();
  assert.equal(calls, 1);
  const fail = async () => {
    throw Error('downstream');
  };
  await assert.rejects(
    runMiddlewares(
      [
        async (_, next) => {
          next();
        }
      ],
      {},
      fail
    ),
    /downstream/
  );
  let caught = false;
  await runMiddlewares(
    [
      async (_, next) => {
        try {
          await next();
        } catch {
          caught = true;
        }
      }
    ],
    {},
    fail
  );
  assert.equal(caught, true);
  await assert.rejects(
    runMiddlewares(
      [
        async (_, next) => {
          next();
          throw Error('outer');
        }
      ],
      {},
      handler
    ),
    /outer/
  );
  assert.equal(calls, 2);
});

test('a ready legacy app discovers its first API after mount', async t => {
  const { entry, put } = await fixture(t);
  await put('index.js', `import {defineChildren} from '${import.meta.resolve('alemonjs')}'; export default defineChildren({})`);
  const app = createTestApp();
  t.after(() => app.dispose());
  const name = 'late-api';
  await app.run(() => loadChildren(entry, name));
  const capability = () => app.run(() => getRuntimeApp(name).capabilities.httpApi);
  assert.equal(capability(), false);
  const routes = router.routes();
  const server = new Koa().use((ctx, next) => app.run(() => routes(ctx, next))).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const token = (session ??= await consoleSession());
  const call = () => fetch('http://127.0.0.1:' + server.address().port + '/apps/' + name + '/api', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal((await call()).status, 404);
  await put('route/api.mjs', "export const GET=ctx=>ctx.body='late'");
  assert.equal(await (await call()).text(), 'late');
  assert.equal(capability(), true);
});

test('legacy synchronous entry, promise return, catch and onion order are preserved', async () => {
  const { runMiddlewares } = await import('../lib/application/api-router/index.js');
  const order = [];
  await runMiddlewares(
    [
      (ctx, next) => {
        order.push('outer');
        const result = next();
        assert.ok(result instanceof Promise);
        assert.equal(result, next());
        order.push('started');
        return result.catch(err => order.push(err.message));
      },
      async (ctx, next) => {
        order.push('inner');
        try {
          await next();
        } finally {
          order.push('finally');
        }
      }
    ],
    {},
    async () => {
      order.push('handler');
      throw Error('caught');
    }
  );
  assert.deepEqual(order, ['outer', 'inner', 'handler', 'started', 'finally', 'caught']);
});

test('entry boundary keeps app and route middleware, excludes ancestors', async t => {
  const { put } = await fixture(t);
  const outer = await put('_middleware.js');
  const entry = await put('plugin/index.js');
  const inside = await put('plugin/_middleware.js');
  const route = await put('plugin/route/_middleware.js');
  await put('plugin/route/api/item.js');
  assert.deepEqual(discoverApiFiles(entry, '/item').middlewarePaths.slice(-3), [outer, inside, route]);
  assert.deepEqual(discoverApiFiles(entry, '/item', { middlewareBoundary: 'entry' }).middlewarePaths, [inside, route]);
  assert.deepEqual(discoverApiFiles(entry, '/item', { middlewareBoundary: 'api' }).middlewarePaths, []);
});

test('default instances follow mount identity and entry, not application names', async t => {
  const { defaultApiRouter, releaseDefaultApiRouter } = await import('../lib/application/runtime/api-router.js');
  const { entry, put } = await fixture(t);
  const first = { name: 'plugin' };
  const instance = defaultApiRouter(first, entry);
  assert.equal(defaultApiRouter(first, entry), instance);
  assert.notEqual(defaultApiRouter({ ...first }, entry), instance);
  releaseDefaultApiRouter(first);
  assert.notEqual(defaultApiRouter(first, entry), instance);
  assert.notEqual(defaultApiRouter(first, await put('other/index.js')), instance);
});

test('warm directory discovery observes add, delete, priority, symlink targets and explicit invalidation', async t => {
  const { entry, put } = await fixture(t);
  const future = Date.now() + 10000;
  t.mock.method(Date, 'now', () => future);
  const root = dirname(entry);
  const lower = await put('route/api/item/index.js');
  const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
  const uncached = createApiRouter(entry, { middlewareBoundary: 'api', cache: false }).apiRouter;
  const run = async router => {
    const files = [];
    const result = await router.dispatch({ method: 'GET' }, '/item', async path => {
      files.push(path);
      return { GET() {}, default: (_, next) => next() };
    });
    return [result.status, ...files];
  };
  async function check(...files) {
    const expected = files.length ? [200, ...files] : [404];
    assert.deepEqual(await run(apiRouter), expected);
    assert.deepEqual(await run(uncached), expected);
  }
  await check(lower);
  await check(lower);
  const mw = await put('route/api/_middleware.js');
  await check(lower, mw);
  const higher = await put('route/api/item.js');
  await check(higher, mw);
  await rm(higher);
  await rm(mw);
  await check(lower);
  const target = join(root, 'target.js');
  await symlink(target, mw, 'file');
  assert.deepEqual(await run(apiRouter), [503]);
  assert.deepEqual(await run(uncached), [503]);
  await put('target.js');
  await check(lower, mw);
  await rm(target);
  assert.deepEqual(await run(apiRouter), [503]);
  assert.deepEqual(await run(uncached), [503]);
  await rm(mw);
  await check(lower);
  apiRouter.clearCache();
  await rm(lower);
  await check();
  await put('route/api/item.js');
  await check(higher);
});

test('vanished API or middleware gives 404, without swallowing dependency or handler errors', async t => {
  const { entry, put } = await fixture(t);
  const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
  const ctx = { method: 'GET' };
  const removeAndImport = async file => {
    await rm(file);
    return import(pathToFileURL(file).href + '?__alemonjs_app_generation=7');
  };
  await put('route/api/deleted.mjs');
  assert.equal((await apiRouter.dispatch(ctx, '/deleted', removeAndImport)).status, 404);
  const file = await put('route/api/ok.mjs');
  await put('route/api/_middleware.js');
  let calls = 0;
  const loader = async path =>
    path === file
      ? {
          GET() {
            calls++;
          }
        }
      : removeAndImport(path);
  assert.equal((await apiRouter.dispatch(ctx, '/ok', loader)).status, 404);
  assert.equal(calls, 0);
  await put('route/api/broken.mjs', "import './missing-dependency.mjs'");
  await assert.rejects(apiRouter.dispatch(ctx, '/broken'), { code: 'ERR_MODULE_NOT_FOUND' });
  const business = Object.assign(Error('business'), { code: 'ENOENT', path: file });
  await assert.rejects(
    apiRouter.dispatch(ctx, '/ok', async () => ({
      GET: async () => {
        calls++;
        await rm(file);
        throw business;
      }
    })),
    e => e === business
  );
  assert.equal(calls, 1);
});

test('a warmed route cannot run after deletion or replacement during import', async t => {
  const { entry, put } = await fixture(t);
  const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
  const path = await put('route/api/check.mjs', 'export function GET(ctx){ctx.hit=true}');
  const ctx = { method: 'GET' };
  await apiRouter.dispatch(ctx, '/check');
  assert.equal(ctx.hit, true);
  for (const replace of [true, false]) {
    ctx.hit = false;
    const result = await apiRouter.dispatch(ctx, '/check', async file => {
      const old = await import(pathToFileURL(file));
      await rm(path);
      if (replace) await put('route/api/check.mjs', 'export function GET(ctx){ctx.hit="changed"}');
      return old;
    });
    assert.equal(ctx.hit, false);
    assert.equal(result.status, replace ? 503 : 404);
  }
});

test('adding a middleware while importing cancels the request, without executing or retrying', async t => {
  const { entry, put } = await fixture(t);
  await put('route/api/x.js', 'export const GET=c=>c.hit=true');
  const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
  const ctx = { method: 'GET' };
  let loads = 0;
  const result = await apiRouter.dispatch(ctx, '/x', async file => {
    loads++;
    await put('route/api/_middleware.js', 'export default c=>c.blocked=true');
    return import(pathToFileURL(file));
  });
  assert.equal(result.status, 503);
  assert.equal(loads, 1);
  assert.equal(ctx.hit, undefined);
  await apiRouter.dispatch(ctx, '/x');
  assert.equal(ctx.blocked, true);
  assert.equal(ctx.hit, undefined);
});

test('real imports follow retargeted handler and middleware links, keeping logical inheritance', async t => {
  const { entry, put } = await fixture(t);
  const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
  const dir = dirname(await put('route/api/.keep'));
  for (const version of ['a', 'b', 'a']) {
    const target = await put(version + '/get.mjs', `export const GET=c=>c.handler='${version}'`);
    const mw = await put(version + '/guard.mjs', `export default async (c,next)=>{c.mw='${version}';await next()}`);
    for (const [name, file] of [
      ['get.mjs', target],
      ['_middleware.mjs', mw]
    ]) {
      const path = join(dir, name);
      await rm(path, { force: true });
      await symlink(file, path, 'file');
    }
    const ctx = { method: 'GET' };
    await apiRouter.dispatch(ctx, '/get');
    assert.deepEqual(ctx, { method: 'GET', handler: version, mw: version });
  }
});

test('unchanged directory metadata cannot hide newly installed middleware', async t => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { entry, put } = await fixture(t);
  const dir = dirname(await put('route/api/x.js', 'export const GET=c=>c.hit=true'));
  const original = fs.statSync;
  const stamp = original(dir);
  const now = Date.now() + 10000;
  t.mock.method(Date, 'now', () => now);
  const stub = t.mock.method(fs, 'statSync', (path, options) => (path === dir ? stamp : original(path, options)));
  syncBuiltinESMExports();
  try {
    const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
    await apiRouter.dispatch({ method: 'GET' }, '/x');
    const mw = await put('route/api/_middleware.js', 'export default c=>c.blocked=true');
    const ctx = { method: 'GET' };
    await apiRouter.dispatch(ctx, '/x');
    assert.equal(ctx.blocked, true);
    assert.equal(ctx.hit, undefined);
    await rm(mw);
    await apiRouter.dispatch(ctx, '/x');
    assert.equal(ctx.hit, true);
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a middleware replaced during route import is not imported under the previous snapshot', async t => {
  const { entry, put } = await fixture(t);
  const route = await put('route/api/use.mjs', 'export const GET=c=>c.called=true');
  const mw = await put('route/api/_middleware.mjs', 'export default async(_,next)=>next()');
  const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
  const ctx = { method: 'GET' };
  const loaded = [];
  const result = await apiRouter.dispatch(ctx, '/use', async path => {
    loaded.push(path);
    if (path === route) {
      await rm(mw);
      await put('route/api/_middleware.mjs', "throw Error('replacement imported too early')");
    }
    return import(pathToFileURL(path));
  });
  assert.equal(result.status, 503);
  assert.deepEqual(loaded, [route]);
  assert.equal(ctx.called, undefined);
});

test('candidate rechecks preserve direct file, extension priority, and new ancestor middleware rules', async t => {
  const { entry, put } = await fixture(t);
  const router = createApiRouter(entry, { middlewareBoundary: 'entry' }).apiRouter;
  const cases = [
    ['route/api/x', 'route/api/x.js', 503],
    ['route/api/y.js', 'route/api/y/index.js', 503],
    ['route/api/z/index.js', 'route/api/z.ts', 503],
    ['route/api/p.ts', 'route/api/p.js', 200],
    ['_middleware.js', 'route/api/n.js', 503]
  ];
  for (const [extra, initial, expected] of cases) {
    const original = await put(initial);
    let calls = 0;
    const name = initial.slice('route/api/'.length).split(/[./]/)[0];
    const result = await router.dispatch({ method: 'GET' }, '/' + name, async (...args) => {
      assert.deepEqual(args, [original]);
      await put(extra);
      router.clearCache();
      return {
        GET: () => {
          calls++;
        }
      };
    });
    assert.equal(result.status, expected, extra);
    assert.equal(calls, Number(expected === 200));
    await rm(join(dirname(entry), extra));
  }
});

test('each step still validates a new middleware before entering the next layer', async t => {
  const { entry, put } = await fixture(t);
  const api = createApiRouter(entry, { middlewareBoundary: 'api' }).apiRouter;
  const outer = await put('route/api/_middleware.js');
  const inner = await put('route/api/test/_middleware.js');
  await put('route/api/test/index.js');
  let calls = 0;
  const result = await api.dispatch({ method: 'GET' }, '/test', async path => {
    if (path === outer)
      return {
        default: async (ctx, next) => {
          await put('route/api/test/_middleware.ts');
          await next();
        }
      };
    if (path === inner)
      return {
        default: async (ctx, next) => {
          calls++;
          await next();
        }
      };
    return {
      GET: () => {
        calls++;
      }
    };
  });
  assert.equal(result.status, 503);
  assert.equal(calls, 0);
});

test('broken middleware links stop discovery, can recover and have explicit legacy opt-out', async t => {
  const { entry, put } = await fixture(t);
  const file = await put('route/api/link.mjs', 'export const GET=c=>c.hit=true');
  const link = join(dirname(file), '_middleware.mjs');
  const target = join(dirname(entry), 'guard.mjs');
  const { apiRouter } = createApiRouter(entry);
  const ctx = { method: 'GET' };
  await apiRouter.dispatch(ctx, '/link');
  ctx.hit = false;
  await symlink(target, link, 'file');
  assert.equal(discoverApiFiles(entry, '/link').status, 503);
  assert.equal((await apiRouter.dispatch(ctx, '/link')).status, 503);
  assert.equal(ctx.hit, false);
  await put('guard.mjs', 'export default c=>c.blocked=true');
  await apiRouter.dispatch(ctx, '/link');
  assert.equal(ctx.blocked, true);
  await rm(target);
  assert.equal((await apiRouter.dispatch(ctx, '/link')).status, 503);
  assert.equal(ctx.hit, false);
  await createApiRouter(entry, { brokenMiddlewareLink: 'ignore' }).apiRouter.dispatch(ctx, '/link');
  assert.equal(ctx.hit, true);
  await rm(link);
  await mkdir(link);
  assert.equal((await apiRouter.dispatch(ctx, '/link')).status, 503);
});

test('a matched file replaced by a directory before capture cannot use the warm handler', async t => {
  const fs = (await import('node:fs')).default;
  const { entry, put } = await fixture(t);
  const file = await put('route/api/x.mjs', 'export const GET=c=>c.hit=true');
  const { apiRouter } = createApiRouter(entry);
  await apiRouter.dispatch({ method: 'GET' }, '/x');
  const native = fs.realpathSync.native;
  let swapped = false;
  const stub = t.mock.method(fs.realpathSync, 'native', (path, ...args) => {
    if (!swapped && path === file) {
      swapped = true;
      fs.unlinkSync(file);
      fs.mkdirSync(file);
    }
    return native(path, ...args);
  });
  const ctx = { method: 'GET' };
  try {
    const result = await apiRouter.dispatch(ctx, '/x');
    assert.equal(swapped, true);
    assert.equal(result.status, 503);
    assert.equal(ctx.hit, undefined);
  } finally {
    stub.mock.restore();
  }
});

test('boundary changes abort in-flight work and affect the next request', async t => {
  const { entry, put } = await fixture(t);
  await put('route/api/x.js', 'export const GET=c=>c.hit=true');
  await put('route/_middleware.js', 'export default c=>c.blocked=true');
  const opts = { middlewareBoundary: 'api' };
  const { apiRouter } = createApiRouter(entry, opts);
  const ctx = { method: 'GET' };
  const result = await apiRouter.dispatch(ctx, '/x', async path => {
    opts.middlewareBoundary = 'entry';
    return import(pathToFileURL(path));
  });
  assert.equal(result.status, 503);
  assert.equal(ctx.hit, undefined);
  await apiRouter.dispatch(ctx, '/x');
  assert.equal(ctx.blocked, true);
});

for (const part of ['handler', 'middleware']) {
  test('same-path ' + part + ' edits reject stale modules across instances until reload', async t => {
    const { entry, put } = await fixture(t);
    const code = "export const GET=c=>c.hit='v1'";
    const guard = "export default async(c,next)=>{c.mw='v1';await next()}";
    await put('route/api/change.mjs', code);
    await put('route/api/_middleware.mjs', guard);
    const { apiRouter } = createApiRouter(entry);
    const ctx = { method: 'GET' };
    await apiRouter.dispatch(ctx, '/change');
    assert.equal(ctx.hit, 'v1');
    const name = part === 'handler' ? 'route/api/change.mjs' : 'route/api/_middleware.mjs';
    const initial = part === 'handler' ? code : guard;
    await put(name, initial.replace('v1', 'v2'));
    apiRouter.clearCache();
    for (const r of [apiRouter, createApiRouter(entry, { cache: false }).apiRouter]) {
      const next = { method: 'GET' };
      assert.equal((await r.dispatch(next, '/change')).status, 503);
      assert.deepEqual(next, { method: 'GET' });
    }
    const fresh = { method: 'GET' };
    await apiRouter.dispatch(fresh, '/change', file => import(pathToFileURL(file).href + '?reload=2'));
    assert.equal(fresh[part === 'handler' ? 'hit' : 'mw'], 'v2');
    await put(name, initial);
    assert.equal((await apiRouter.dispatch({ method: 'GET' }, '/change')).status, 200);
  });
}

test('a broken link added during import stops advancement and a symlink cycle fails closed', async t => {
  const { entry, put } = await fixture(t);
  const endpoint = await put('route/api/during.mjs', 'export function GET(ctx){ctx.hit=true}');
  const link = join(dirname(endpoint), '_middleware.mjs');
  const { apiRouter } = createApiRouter(entry);
  const ctx = { method: 'GET' };
  const result = await apiRouter.dispatch(ctx, '/during', async path => {
    await symlink(join(dirname(entry), 'gone.mjs'), link, 'file');
    return import(pathToFileURL(path));
  });
  assert.equal(result.status, 503);
  await rm(link);
  await symlink(link, link, 'file');
  assert.equal((await apiRouter.dispatch(ctx, '/during')).status, 503);
  assert.equal(ctx.hit, undefined);
});

test('first import overlapping an edit cannot establish an incorrect module baseline', async t => {
  const { entry, put } = await fixture(t);
  const { apiRouter } = createApiRouter(entry);
  await put('route/api/cold.mjs', 'export const GET=ctx=>ctx.v=1');
  const ctx = { method: 'GET' };
  const result = await apiRouter.dispatch(ctx, '/cold', async path => {
    const mod = await import(pathToFileURL(path));
    await put('route/api/cold.mjs', 'export const GET=ctx=>ctx.v=2');
    return mod;
  });
  assert.equal(result.status, 503);
  assert.equal((await apiRouter.dispatch(ctx, '/cold')).status, 503);
  assert.equal(ctx.v, undefined);
  const fresh = await apiRouter.dispatch(ctx, '/cold', file => import(pathToFileURL(file).href + '?reload=3'));
  assert.equal(fresh.status, 200);
  assert.equal(ctx.v, 2);
});

test('direct siblings share one parent resolution per checkpoint, never across next', { skip: process.platform === 'win32' }, async t => {
  const fs = (await import('node:fs')).default;
  const { entry, put } = await fixture(t);
  const file = await put('route/api/item.js');
  const parent = dirname(file);
  await put('route/api/_middleware.js');
  await put('route/api/_middleware.ts');
  const native = fs.realpathSync.native;
  let queries = 0;
  const stub = t.mock.method(fs.realpathSync, 'native', (path, ...args) => {
    if (path === parent) queries++;
    return native(path, ...args);
  });
  try {
    const router = createApiRouter(entry, { middlewareBoundary: 'api' }).apiRouter;
    const checkpoints = [];
    const load = async path =>
      path === file
        ? { GET: () => checkpoints.push(queries) }
        : {
            default: (_, next) => {
              checkpoints.push(queries);
              return next();
            }
          };
    assert.equal((await router.dispatch({ method: 'GET' }, '/item', load)).status, 200);
    assert.deepEqual(checkpoints, [1, 2, 3]);
  } finally {
    stub.mock.restore();
  }
});

test('synchronous next sees newly installed ancestor guards even with a shared leaf directory', async t => {
  const fs = (await import('node:fs')).default;
  const { entry, put } = await fixture(t);
  const file = await put('route/api/child/item.js');
  const guard = await put('route/api/child/_middleware.js');
  const ancestor = join(dirname(entry), '_middleware.ts');
  const router = createApiRouter(entry).apiRouter;
  let called = 0;
  const load = async path => {
    if (path === file) return { GET: () => called++ };
    if (path === guard)
      return {
        default: (_, next) => {
          fs.writeFileSync(ancestor, '');
          return next();
        }
      };
    return {
      default: ctx => {
        ctx.blocked = true;
      }
    };
  };
  assert.equal((await router.dispatch({ method: 'GET' }, '/child/item', load)).status, 503);
  const ctx = { method: 'GET' };
  assert.equal((await router.dispatch(ctx, '/child/item', load)).status, 200);
  assert.equal(ctx.blocked, true);
  assert.equal(called, 0);
});

for (const phase of ['siblings', 'absent']) {
  test('retarget during ' + phase + ' checks cannot enter the previous handler', { skip: process.platform === 'win32' }, async t => {
    const fs = (await import('node:fs')).default;
    const { syncBuiltinESMExports } = await import('node:module');
    const { entry, put } = await fixture(t);
    const mount = join(dirname(entry), 'route', 'api');
    await mkdir(dirname(mount));
    const first = dirname(await put('a/item.js'));
    const second = dirname(await put('b/item.js'));
    await put('a/_middleware.js');
    if (phase === 'siblings') fs.linkSync(join(first, '_middleware.js'), join(second, '_middleware.js'));
    else await put('b/_middleware.js');
    await symlink(first, mount, 'dir');
    await symlink(second, mount + '.next', 'dir');
    let armed = false,
      swapped = false,
      calls = 0;
    const stubs = ['statSync', 'lstatSync'].map(key => {
      const original = fs[key];
      return t.mock.method(fs, key, (path, opts) => {
        const stat = original(path, opts);
        if (armed && !swapped && (phase === 'siblings' ? opts?.bigint && basename(path) === 'item.js' : basename(path) === '_middleware.ts')) {
          fs.renameSync(mount + '.next', mount);
          swapped = true;
        }
        return stat;
      });
    });
    syncBuiltinESMExports();
    try {
      const load = async path =>
        basename(path) === 'item.js'
          ? { GET: () => calls++ }
          : {
              default: (_, next) => {
                armed = true;
                return next();
              }
            };
      const result = await createApiRouter(entry, { middlewareBoundary: 'api' }).apiRouter.dispatch({ method: 'GET' }, '/item', load);
      assert.equal(swapped, true);
      assert.equal(result.status, 503);
      assert.equal(calls, 0);
    } finally {
      for (const stub of stubs) stub.mock.restore();
      syncBuiltinESMExports();
    }
  });
}

test('same-named external leaf symlinks and ignored broken guards remain compatible', async t => {
  const { entry, put } = await fixture(t);
  const dir = dirname(await put('route/api/placeholder'));
  for (const name of ['item.js', '_middleware.js']) await symlink(await put('external/' + name), join(dir, name), 'file');
  const target = join(dirname(entry), 'late.js');
  await symlink(target, join(dir, '_middleware.ts'), 'file');
  const router = createApiRouter(entry, { brokenMiddlewareLink: 'ignore', middlewareBoundary: 'api' }).apiRouter;
  let calls = 0;
  const load = async path => (basename(path) === 'item.js' ? { GET: () => calls++ } : { default: (_, next) => next() });
  assert.equal((await router.dispatch({ method: 'GET' }, '/item', load)).status, 200);
  assert.equal(
    (
      await router.dispatch({ method: 'GET' }, '/item', async path => {
        if (basename(path) === 'item.js') await put('late.js');
        return load(path);
      })
    ).status,
    503
  );
  assert.equal(calls, 1);
});

test('nested direct guards verify each directory but a newly redirected child gets fully checked', { skip: process.platform === 'win32' }, async t => {
  const fs = (await import('node:fs')).default;
  const { entry, put } = await fixture(t);
  const root = dirname(await put('route/api/_middleware.js'));
  await put('route/api/a/_middleware.js');
  const leaf = dirname(await put('route/api/a/b/item.js'));
  await put('route/api/a/b/_middleware.js');
  const replacement = dirname(await put('alternate/item.js'));
  await put('alternate/_middleware.js');
  const native = fs.realpathSync.native;
  let redirected = false;
  const resolutions = [];
  const stub = t.mock.method(fs.realpathSync, 'native', (path, ...args) => {
    if ([root, dirname(leaf), leaf].includes(path)) resolutions.push(path);
    return native(path, ...args);
  });
  try {
    const api = createApiRouter(entry, { middlewareBoundary: 'api' }).apiRouter;
    const calls = [];
    const load = async path =>
      path.endsWith('item.js')
        ? { GET: () => calls.push('hit') }
        : {
            default: (ctx, next) => {
              if (ctx.redirect && !redirected) {
                fs.renameSync(leaf, leaf + '.previous');
                fs.symlinkSync(replacement, leaf, 'dir');
                redirected = true;
              }
              return next();
            }
          };
    assert.equal((await api.dispatch({ method: 'GET' }, '/a/b/item', load)).status, 200);
    assert.deepEqual(resolutions, Array.from({ length: 4 }, () => [leaf, dirname(leaf), root]).flat());
    assert.equal((await api.dispatch({ method: 'GET', redirect: true }, '/a/b/item', load)).status, 503);
    assert.equal(redirected, true);
    assert.deepEqual(calls, ['hit']);
    assert.equal((await api.dispatch({ method: 'GET' }, '/a/b/item', load)).status, 200);
    assert.deepEqual(calls, ['hit', 'hit']);
  } finally {
    stub.mock.restore();
  }
});

test('a case-only rename of a nested directory cannot serve the previous canonical path', { skip: process.platform === 'win32' }, async t => {
  const fs = (await import('node:fs')).default;
  const { entry, put } = await fixture(t);
  const parent = dirname(await put('route/api/_middleware.js'));
  const child = dirname(await put('route/api/child/item.js'));
  await put('route/api/child/_middleware.js');
  let called = false;
  const load = async path =>
    path.endsWith('item.js')
      ? {
          GET: () => {
            called = true;
          }
        }
      : {
          default: (_, next) => {
            if (dirname(path) === parent) fs.renameSync(child, join(parent, 'Child'));
            return next();
          }
        };
  const result = await createApiRouter(entry, { middlewareBoundary: 'api' }).apiRouter.dispatch({ method: 'GET' }, '/child/item', load);
  assert.ok([404, 503].includes(result.status));
  assert.equal(called, false);
});

for (const nativeLoader of [true, false]) {
  for (const position of ['root', 'middle', 'above child', 'empty root', 'empty middle']) {
    const nested = position.endsWith('middle');
    const deep = position === 'above child';
    test(
      `retarget ${position} guard with unchanged leaf during final resolution (${nativeLoader ? 'ESM' : 'custom'})`,
      { skip: process.platform === 'win32' },
      async t => {
        const fs = (await import('node:fs')).default;
        const { entry, put } = await fixture(t);
        const base = dirname(entry);
        const mount = join(base, 'route/api', nested ? 'middle' : '');
        await mkdir(dirname(mount), { recursive: true });
        const pass = 'export default (_,next)=>next()';
        if (nested) await put('route/api/_middleware.js', pass);
        const old = dirname(await put(position.startsWith('empty') ? 'old/placeholder' : 'old/_middleware.js', pass));
        const fresh = dirname(await put('fresh/_middleware.js', 'export default c=>{c.blocked=true}'));
        await put('old/child/_middleware.js', 'export default (c,next)=>{c.arm();return next()}');
        await put(deep ? 'old/child/deeper/item.js' : 'old/child/item.js', 'export const GET=c=>{c.hit=true}');
        await symlink(old, mount, 'dir');
        await symlink(fresh, mount + '.next', 'dir');
        await symlink(join(old, 'child'), join(fresh, 'child'), 'dir');
        const leaf = join(mount, 'child');
        const native = fs.realpathSync.native;
        let armed = false,
          switched = false;
        const stub = t.mock.method(fs.realpathSync, 'native', (path, ...args) => {
          if (armed && !switched && path === leaf) {
            fs.renameSync(mount + '.next', mount);
            switched = true;
          }
          return native(path, ...args);
        });
        try {
          const custom = async path => {
            if (basename(path) === 'item.js')
              return {
                GET: c => {
                  c.hit = true;
                }
              };
            if (dirname(path) === leaf)
              return {
                default: (c, next) => {
                  c.arm();
                  return next();
                }
              };
            if (dirname(path) === mount && switched)
              return {
                default: c => {
                  c.blocked = true;
                }
              };
            return { default: (_, next) => next() };
          };
          const api = createApiRouter(entry, { middlewareBoundary: 'api' }).apiRouter;
          const ctx = {
            method: 'GET',
            arm() {
              armed = true;
            }
          };
          const dispatch = () =>
            api.dispatch(ctx, nested ? '/middle/child/item' : deep ? '/child/deeper/item' : '/child/item', nativeLoader ? undefined : custom);
          const result = await dispatch();
          assert.equal(switched, true);
          assert.equal(result.status, 503);
          assert.equal(ctx.hit, undefined);
          assert.equal((await dispatch()).status, 200);
          assert.equal(ctx.blocked, true);
          assert.equal(ctx.hit, undefined);
        } finally {
          stub.mock.restore();
        }
      }
    );
  }
}

for (const phase of ['handler', 'middleware']) {
  test('a mount changed during ' + phase + ' import cannot read retired exports', async t => {
    const { entry, put } = await fixture(t);
    const handler = await put('route/api/item.js');
    await put('route/api/_middleware.js');
    const router = createApiRouter(entry, { middlewareBoundary: 'api' }).apiRouter;
    let generation = 1,
      staleReads = 0,
      calls = 0;
    const dispatch = () => {
      const owner = generation;
      const check = () => {
        if (owner !== generation) throw Error('retired mount');
      };
      return router.dispatch(
        { method: 'GET' },
        '/item',
        async path => {
          const route = path === handler;
          if (owner === 1 && route === (phase === 'handler')) generation++;
          return Object.defineProperty({}, route ? 'GET' : 'default', {
            get() {
              if (generation !== owner) staleReads++;
              return route ? () => calls++ : (_, next) => next();
            }
          });
        },
        check
      );
    };
    await assert.rejects(dispatch(), /retired mount/);
    assert.equal(staleReads, 0);
    assert.equal(calls, 0);
    assert.equal((await dispatch()).status, 200);
    assert.equal(calls, 1);
  });
}

test('noncontiguous ancestor guard retarget with direct and linked siblings blocks advancement', async t => {
  const { entry, put } = await fixture(t);
  const guard = await put('route/api/_middleware.js', 'export default (_,next)=>next()');
  const linked = join(dirname(guard), '_middleware.mjs');
  const allow = await put('guards/allow.mjs', 'export default (_,next)=>next()');
  const deny = await put('guards/deny.mjs', 'export default c=>{c.denied=true}');
  await symlink(allow, linked, 'file');
  await put('route/api/gap/child/_middleware.js', 'export default async (c,next)=>{await c.change();await next();await next()}');
  await put('route/api/gap/child/item.js', 'export const GET=c=>c.called++');
  const router = createApiRouter(entry, { middlewareBoundary: 'api' }).apiRouter;
  const ctx = {
    method: 'GET',
    called: 0,
    async change() {
      await rm(linked);
      await symlink(deny, linked, 'file');
    }
  };
  assert.equal((await router.dispatch(ctx, '/gap/child/item')).status, 503);
  assert.equal(ctx.called, 0);
  assert.equal((await router.dispatch(ctx, '/gap/child/item')).status, 200);
  assert.equal(ctx.denied, true);
  assert.equal(ctx.called, 0);
});

test('late guard aliases follow the filesystem lookup rules across next', async t => {
  const { entry, put } = await fixture(t);
  const file = await put('route/api/child/item.js');
  const guard = await put('route/api/child/_middleware.js');
  const root = dirname(dirname(file));
  const { lstatSync, writeFileSync } = await import('node:fs');
  const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
  let added = false;
  let calls = 0;
  const load = async path => {
    if (path === file) return { GET: () => calls++ };
    if (path === guard) {
      return {
        default: (_, next) => {
          if (!added) writeFileSync(join(root, '_MIDDLEWARE.JS'), '');
          added = true;
          return next();
        }
      };
    }
    return {
      default: ctx => {
        ctx.denied = true;
      }
    };
  };
  const first = await apiRouter.dispatch({ method: 'GET' }, '/child/item', load);
  assert.ok(added);
  const alias = Boolean(lstatSync(join(root, '_middleware.js'), { throwIfNoEntry: false }));
  assert.equal(first.status, alias ? 503 : 200);
  const ctx = { method: 'GET' };
  assert.equal((await apiRouter.dispatch(ctx, '/child/item', load)).status, 200);
  assert.equal(Boolean(ctx.denied), alias);
  assert.equal(calls, alias ? 0 : 2);
});

test('dispatch pins guards before the caller can install a new one in the same turn', async t => {
  const { writeFileSync } = await import('node:fs');
  const { entry, put } = await fixture(t);
  const file = await put('route/api/item.js');
  const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
  const calls = [];
  const load = async path =>
    path === file
      ? { GET: () => calls.push('handler') }
      : {
          default: (_, next) => {
            calls.push('middleware');
            return next();
          }
        };
  const pending = apiRouter.dispatch({ method: 'GET' }, '/item', load);
  writeFileSync(join(dirname(file), '_middleware.js'), '');
  assert.deepEqual(await pending, { status: 503, reason: 'changed' });
  assert.deepEqual(calls, []);
  assert.equal((await apiRouter.dispatch({ method: 'GET' }, '/item', load)).status, 200);
  assert.deepEqual(calls, ['middleware', 'handler']);
});

for (const leaf of ['item.js', '_middleware.js']) {
  for (const initial of ['file', 'link']) {
    for (const native of [false, true]) {
      const label = [leaf, initial, native ? 'ESM' : 'custom'].join(' / ');
      test('switching a sibling during missing guard probes stops dispatch: ' + label, { skip: process.platform === 'win32' }, async t => {
        const fs = (await import('node:fs')).default;
        const { syncBuiltinESMExports } = await import('node:module');
        const { entry, put } = await fixture(t);
        const source = (name, version) =>
          name === 'item.js'
            ? `export function GET(ctx){ctx.hit('${version}')}`
            : `export default function guard(ctx,next){ctx.arm('${version}');return next()}`;
        const directory = dirname(await put('route/api/old.js', source(leaf, 'old')));
        await put('route/api/new.js', source(leaf, 'new'));
        const other = leaf === 'item.js' ? '_middleware.js' : 'item.js';
        await put('route/api/' + other, source(other, 'fixed'));
        const link = join(directory, leaf);
        if (initial === 'link') await symlink('old.js', link, 'file');
        else await put('route/api/' + leaf, source(leaf, 'old'));
        await symlink('new.js', link + '.next', 'file');
        const calls = [];
        const guards = [];
        const ctx = { method: 'GET', hit: v => calls.push(v), arm: v => guards.push(v) };
        let swapped = false;
        const original = fs.lstatSync;
        const stub = t.mock.method(fs, 'lstatSync', (path, options) => {
          const stat = original(path, options);
          if (guards.length && !swapped && path === join(directory, '_middleware.ts')) {
            fs.renameSync(link + '.next', link);
            swapped = true;
          }
          return stat;
        });
        syncBuiltinESMExports();
        try {
          const load = async path => {
            const version = path !== link ? 'fixed' : basename(fs.realpathSync.native(path)) === 'new.js' ? 'new' : 'old';
            if (basename(path) === 'item.js') return { GET: c => c.hit(version) };
            return {
              default: (c, next) => {
                c.arm(version);
                return next();
              }
            };
          };
          const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
          const dispatch = () => apiRouter.dispatch({ ...ctx }, '/item', native ? undefined : load);
          assert.deepEqual(await dispatch(), { status: 503, reason: 'changed' });
          assert.ok(swapped);
          assert.deepEqual(calls, []);
          assert.equal((await dispatch()).status, 200);
          assert.deepEqual(calls, [leaf === 'item.js' ? 'new' : 'fixed']);
          assert.deepEqual(guards, leaf === 'item.js' ? ['fixed', 'fixed'] : ['old', 'new']);
        } finally {
          stub.mock.restore();
          syncBuiltinESMExports();
        }
      });
    }
  }
}

for (const name of ['item.js', '_middleware.js']) {
  test('custom loader cannot expose a stale export getter after replacing ' + name, async t => {
    const { entry, put } = await fixture(t);
    await put('route/api/item.js');
    await put('route/api/_middleware.js');
    const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
    const seen = [];
    const result = await apiRouter.dispatch({ method: 'GET' }, '/item', async path => {
      if (basename(path) !== name) return { GET() {} };
      await writeFile(path, 'replacement');
      const key = name === 'item.js' ? 'GET' : 'default';

      return {
        get [key]() {
          seen.push(key);

          return () => {};
        }
      };
    });

    assert.deepEqual(result, { status: 503, reason: 'changed' });
    assert.deepEqual(seen, []);
  });
}

test('a moved target directory cannot hide a changed real path behind an unchanged inode', { skip: process.platform === 'win32' }, async t => {
  const fs = (await import('node:fs')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const { entry, put } = await fixture(t);
  const directory = dirname(await put('route/api/_middleware.js'));
  const previous = dirname(await put('route/api/v1/source.js'));
  const moved = join(directory, 'v2');
  const link = join(directory, 'item.js');
  const retarget = (from, to) => {
    fs.renameSync(from, to);
    fs.symlinkSync(join(to, 'source.js'), link + '.next', 'file');
    fs.renameSync(link + '.next', link);
  };
  await symlink(join(previous, 'source.js'), link, 'file');
  let armed = false;
  let called = false;
  const original = fs.lstatSync;
  const stub = t.mock.method(fs, 'lstatSync', (path, options) => {
    if (armed && path === join(directory, '_middleware.ts')) {
      armed = false;
      retarget(moved, previous);
    }

    return original(path, options);
  });
  syncBuiltinESMExports();
  try {
    const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
    const result = await apiRouter.dispatch({ method: 'GET' }, '/item', async path =>
      path === link
        ? {
            GET() {
              called = true;
            }
          }
        : {
            default(ctx, next) {
              retarget(previous, moved);
              armed = true;

              return next();
            }
          }
    );

    assert.deepEqual(result, { status: 503, reason: 'changed' });
    assert.equal(called, false);
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
});

for (const boundary of ['filesystem', 'entry', 'api']) {
  test('a lone endpoint retains the ' + boundary + ' boundary when a missing ancestor guard appears', async t => {
    const fs = (await import('node:fs')).default;
    const { entry, put } = await fixture(t);
    const old = dirname(await put('old/api/item.js'));
    const fresh = dirname(await put('fresh/_middleware.js'));
    const mount = join(dirname(entry), 'route');
    const endpoint = join(mount, 'api/item.js');
    await symlink(dirname(old), mount, 'junction');
    await symlink(old, join(fresh, 'api'), 'junction');
    await symlink(fresh, mount + '.next', 'junction');
    let reads = 0;
    let armed = false;
    const native = fs.realpathSync.native;
    const stub = t.mock.method(fs.realpathSync, 'native', (path, ...args) => {
      if (armed && path === endpoint && ++reads === 2) {
        // Windows cannot atomically replace an existing directory junction.
        if (process.platform === 'win32') fs.renameSync(mount, mount + '.parked');
        fs.renameSync(mount + '.next', mount);
      }

      return native(path, ...args);
    });
    try {
      const { apiRouter } = createApiRouter(entry, boundary === 'filesystem' ? {} : { middlewareBoundary: boundary });
      const ctx = { method: 'GET' };
      const load = async path =>
        path === endpoint
          ? {
              get GET() {
                armed = true;

                return c => {
                  c.hit = true;
                };
              }
            }
          : {
              default(c) {
                c.blocked = true;
              }
            };
      const result = await apiRouter.dispatch(ctx, '/item', load);
      assert.ok(reads >= 2);
      assert.equal(result.status, boundary === 'api' ? 200 : 503);
      assert.equal(ctx.hit, boundary === 'api' ? true : undefined);
      const next = { method: 'GET' };
      assert.equal((await apiRouter.dispatch(next, '/item', load)).status, 200);
      assert.equal(next.blocked, boundary === 'api' ? undefined : true);
      assert.equal(next.hit, boundary === 'api' ? true : undefined);
    } finally {
      stub.mock.restore();
    }
  });
}

for (const change of ['file', 'mount']) {
  test('reading the request method cannot expose a retired custom export after a ' + change + ' change', async t => {
    const { writeFileSync } = await import('node:fs');
    const { entry, put } = await fixture(t);
    const path = await put('route/api/item.js');
    const { apiRouter } = createApiRouter(entry, { middlewareBoundary: 'api' });
    let active = true;
    const events = [];
    const ctx = {
      get method() {
        events.push('method');
        if (change === 'file') writeFileSync(path, 'new version');
        else active = false;
        return 'GET';
      }
    };
    const load = async () => ({
      get GET() {
        events.push('export');
        return () => events.push('handler');
      }
    });
    const pending = apiRouter.dispatch(ctx, '/item', load, () => {
      if (!active) throw Error('retired mount');
    });
    if (change === 'file') assert.deepEqual(await pending, { status: 503, reason: 'changed' });
    else await assert.rejects(pending, /retired mount/);
    assert.deepEqual(events, ['method']);
    assert.equal((await apiRouter.dispatch({ method: 'GET' }, '/item', load)).status, 200);
    assert.deepEqual(events, ['method', 'export', 'handler']);
  });
}

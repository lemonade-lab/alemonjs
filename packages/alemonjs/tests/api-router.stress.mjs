import assert from 'node:assert/strict';
import test from 'node:test';
import { runMiddlewares } from '../lib/application/api-router/index.js';

test('10,000 nested middleware layers never overflow or invoke a second handler', async () => {
  const ctx = { depth: 0, calls: 0 };
  const chain = Array.from({ length: 10000 }, () => async (ctx, next) => {
    ctx.depth++;
    await next();
    await next();
  });
  await runMiddlewares(chain, ctx, async ctx => {
    ctx.calls++;
  });
  assert.deepEqual(ctx, { depth: 10000, calls: 1 });
});

test('10,000 isolated requests with concurrent, detached, late and rejected next calls', async () => {
  const chain = [
    async (ctx, next) => {
      ctx.later = next;
      next();
      next();
    },
    async (ctx, next) => {
      await Promise.all([next(), next(), next()]);
    },
    async (ctx, next) => {
      if (ctx.id % 5 !== 0) await next();
    }
  ];
  let executed = 0;
  let failed = 0;
  for (let batch = 0; batch < 20; batch++) {
    await Promise.all(
      Array.from({ length: 500 }, async (_, i) => {
        const ctx = { id: batch * 500 + i, calls: 0 };
        const result = runMiddlewares(chain, ctx, async ctx => {
          await new Promise(resolve => setImmediate(resolve));
          executed++;
          ctx.calls++;
          if (ctx.id % 7 === 0) throw Error('expected failure');
        });
        if (ctx.id % 5 !== 0 && ctx.id % 7 === 0) {
          await assert.rejects(result, /expected failure/);
          failed++;
        } else await result;
        await ctx.later();
        assert.equal(ctx.calls, Number(ctx.id % 5 !== 0));
      })
    );
  }
  assert.equal(executed, 8000);
  assert.equal(failed, 1143);
});

test('10,000 file dispatches recheck directory changes and bound discovery memory', async t => {
  const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { resolveApiFiles } = await import('../lib/application/api-router/discovery.js');
  const { createApiRouter } = await import('alemonjs/router');
  const root = await mkdtemp(join(tmpdir(), 'alemon-api-cache-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const entry = join(root, 'index.js');
  const api = join(root, 'route', 'api');
  const cache = new Map();
  const options = { middlewareBoundary: 'api' };
  for (let i = 0; i < 320; i++) {
    const dir = join(api, String(i));
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'index.js'), '');
    assert.equal(resolveApiFiles(entry, '/' + i, options, cache).status, 200);
    assert.ok(cache.size <= 256);
  }
  assert.equal(cache.size, 256);
  for (let i = 0; i < 1000; i++) assert.equal(resolveApiFiles(entry, '/missing' + i, options, cache).status, 404);
  assert.equal(cache.size, 256);
  const middleware = join(api, '0', '_middleware.js');
  const { apiRouter } = createApiRouter(entry, options);
  const load = async file =>
    file === middleware
      ? {
          default: (ctx, next) => {
            ctx.visits++;
            return next();
          }
        }
      : {
          GET(ctx) {
            ctx.calls++;
          }
        };
  for (let round = 0; round < 100; round++) {
    const enabled = round % 2 === 0;
    if (enabled) await writeFile(middleware, '');
    else await rm(middleware);
    await Promise.all(
      Array.from({ length: 100 }, async () => {
        const ctx = { method: 'GET', visits: 0, calls: 0 };
        assert.equal((await apiRouter.dispatch(ctx, '/0', load)).status, 200);
        assert.equal(ctx.calls, 1);
        assert.equal(ctx.visits, Number(enabled));
      })
    );
  }
});

test('1,024 in-flight requests never cross an API deletion, replacement, middleware addition or link switch', { timeout: 60000 }, async t => {
  const { mkdir, mkdtemp, rm, rename, symlink, writeFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { createApiRouter } = await import('alemonjs/router');
  const root = await mkdtemp(join(tmpdir(), 'api-snapshot-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'route', 'api');
  await mkdir(dir, { recursive: true });
  const { apiRouter } = createApiRouter(join(root, 'index.mjs'), { middlewareBoundary: 'api' });
  const route = join(dir, 'x.mjs');
  const mw = join(dir, '_middleware.mjs');
  const late = join(dir, '_middleware.js');
  for (const v of ['a', 'b']) {
    await writeFile(join(root, v + '.mjs'), `export default async (ctx,next)=>{ctx.version='${v}';await ctx.wait();await next();await next()}`);
  }
  const state = { calls: 0 };
  const code = 'export function GET(ctx){ctx.state.calls++}';
  for (let i = 0; i < 16; i++) {
    await rm(mw, { force: true });
    await rm(late, { force: true });
    await symlink(join(root, 'a.mjs'), mw, 'file');
    await writeFile(route, code);
    const entered = Promise.withResolvers(),
      release = Promise.withResolvers();
    let waiting = 0;
    const requests = Promise.all(
      Array.from({ length: 64 }, async () => {
        const ctx = {
          state,
          method: 'GET',
          wait() {
            if (++waiting === 64) entered.resolve();
            return release.promise;
          }
        };
        const result = await apiRouter.dispatch(ctx, '/x');
        assert.equal(ctx.version, 'a');
        return result.status;
      })
    );
    try {
      await Promise.race([
        entered.promise,
        requests.then(() => {
          throw Error('unexpected early completion');
        })
      ]);
      switch (i % 4) {
        case 0:
          await rm(route);
          break;
        case 1:
          await writeFile(route + '.tmp', code + ';');
          await rename(route + '.tmp', route);
          break;
        case 2:
          await writeFile(late, 'export default ()=>{}');
          break;
        case 3:
          await rm(mw);
          await symlink(join(root, 'b.mjs'), mw, 'file');
          break;
      }
    } finally {
      release.resolve();
    }
    for (const status of await requests) assert.equal(status, i % 4 === 0 ? 404 : 503);
    assert.equal(state.calls, 0);
  }
});

test('4,096 concurrent requests fail closed on broken links, non-files and cached module conflicts', async t => {
  const { mkdir, mkdtemp, rm, rename, symlink, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createApiRouter } = await import('alemonjs/router');
  const root = await mkdtemp(join(tmpdir(), 'api-revision-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'route', 'api');
  await mkdir(dir, { recursive: true });
  const handler = join(dir, 'h.mjs');
  const target = join(root, 'guard.mjs');
  const code = 'export function GET(c){c.stats.calls++}';
  const guard = 'export default async(c,next)=>{c.stats.checks++;await next()}';
  await writeFile(handler, code);
  await writeFile(target, guard);
  await symlink(target, join(dir, '_middleware.mjs'), 'file');
  const entry = join(root, 'index.js');
  const routers = [true, false].map(cache => createApiRouter(entry, { cache, middlewareBoundary: 'api' }).apiRouter);
  const stats = { calls: 0, checks: 0 };
  const request = async (i, status) => {
    const result = await routers[i % 2].dispatch({ method: 'GET', stats }, '/h');
    assert.equal(result.status, status);
  };
  await request(0, 200);
  for (let round = 0; round < 32; round++) {
    const type = round % 4;
    if (type === 0) await rename(target, target + '.off');
    if (type === 1) {
      await rm(target);
      await mkdir(target);
    }
    if (type === 2) await writeFile(target, guard + ';');
    if (type === 3) await writeFile(handler, code + ';');
    for (const r of routers) r.clearCache();
    const before = { ...stats };
    await Promise.all(Array.from({ length: 128 }, (_, i) => request(i, 503)));
    assert.deepEqual(stats, before);
    if (type === 0) await rename(target + '.off', target);
    if (type === 1) await rm(target, { recursive: true });
    await writeFile(target, guard);
    await writeFile(handler, code);
    await request(round, 200);
  }
  assert.deepEqual(stats, { calls: 33, checks: 33 });
});

test('concurrent sibling checks reject parent retargets even with identical hard-linked files', { skip: process.platform === 'win32' }, async t => {
  const { link, mkdir, mkdtemp, rename, rm, symlink, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createApiRouter } = await import('alemonjs/router');
  const root = await mkdtemp(join(tmpdir(), 'api-parent-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mount = join(root, 'route', 'api');
  for (const dir of ['a', 'b', 'route']) await mkdir(join(root, dir));
  for (const name of ['item.js', '_middleware.js']) {
    await writeFile(join(root, 'a', name), '');
    await link(join(root, 'a', name), join(root, 'b', name));
  }
  await symlink(join(root, 'a'), mount, 'dir');
  let calls = 0;
  const load = async path =>
    path.endsWith('item.js')
      ? { GET: () => calls++ }
      : {
          default: async (ctx, next) => {
            await ctx.wait();
            return next();
          }
        };
  const parallel = process.env.ALEMON_API_STRESS === '1' ? 128 : 8;
  for (const cache of [true, false]) {
    const router = createApiRouter(join(root, 'index.js'), { cache }).apiRouter;
    for (let i = 0; i < 8; i++) {
      const gate = Promise.withResolvers();
      const ready = Promise.withResolvers();
      let waiting = 0;
      const wait = () => {
        if (++waiting === parallel) ready.resolve();
        return gate.promise;
      };
      const batch = Promise.all(Array.from({ length: parallel }, () => router.dispatch({ method: 'GET', wait }, '/item', load)));
      try {
        await Promise.race([ready.promise, batch.then(() => assert.fail('unexpected early completion'))]);
        await symlink(join(root, i % 2 ? 'a' : 'b'), mount + '.tmp', 'dir');
        await rename(mount + '.tmp', mount);
      } finally {
        gate.resolve();
      }
      for (const result of await batch) assert.equal(result.status, 503);
    }
  }
  assert.equal(calls, 0);
});

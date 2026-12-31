// Run after building alemonjs. Count probes separately so instrumentation does not skew timings.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import Koa from 'koa';
import { loadChildren, shutdownLogger } from 'alemonjs';
import { createApiRouter, discoverApiFiles } from 'alemonjs/router';
import { createTestApp } from 'alemonjs/testing';
import router from '../lib/application/runtime/http/routers/router.js';
import { consoleSession } from './console-session.mjs';

const root = await mkdtemp(join(tmpdir(), 'api-bench-'));
const entry = join(root, 'index.mjs');
const base = join(root, 'route', 'api');
const app = createTestApp();
let server;
const route = '/a/b/c';
// Optional argument points to a saved lib/application/api-router directory.
const baseline = process.argv[2];
const variants = [];
if (baseline) {
  const { createApiRouter: previous } = await import(pathToFileURL(join(baseline, 'index.js')).href);
  const { discoverApiFiles: discover } = await import(pathToFileURL(join(baseline, 'discovery.js')).href);
  variants.push({ name: 'before', router: previous(entry).apiRouter, discover });
}
variants.push({ name: 'current', router: createApiRouter(entry).apiRouter, discover: discoverApiFiles });
let apiRouter;
let discover;
let select;

const loader = async () => ({
  GET(ctx) {
    ctx.hit = true;
  },
  default: (_, next) => next()
});
const context = { method: 'GET' };
const counts = {};
function probes() {
  const restore = [];
  for (const [object, key] of [
    [fs, 'existsSync'],
    [fs, 'statSync'],
    [fs, 'lstatSync'],
    [fs, 'readdirSync'],
    [fs.realpathSync, 'native']
  ]) {
    const original = object[key];
    counts[key] = 0;
    object[key] = (...args) => {
      counts[key]++;
      return original(...args);
    };
    restore.push(() => {
      object[key] = original;
    });
  }
  syncBuiltinESMExports();
  return () => {
    for (const fn of restore) fn();
    syncBuiltinESMExports();
  };
}
async function bench(name, run, n = 100) {
  const times = variants.map(() => []);
  const checks = [];
  for (let round = 0; round <= 12; round++) {
    const order = [...variants.keys()];
    if (round % 2 === 0) order.reverse();
    for (const index of order) {
      apiRouter = variants[index].router;
      discover = variants[index].discover;
      select?.(apiRouter);
      if (!round) {
        for (let i = 0; i < 25; i++) await run();
        const restore = probes();
        try {
          await run();
        } finally {
          restore();
        }
        checks[index] = { ...counts };
        continue;
      }
      const begin = performance.now();
      for (let i = 0; i < n; i++) await run();
      times[index].push(((performance.now() - begin) * 1000) / n);
    }
  }
  for (const [i, v] of variants.entries()) {
    const sorted = times[i].sort((a, b) => a - b);
    const median = (sorted[5] + sorted[6]) / 2;
    const queries = Object.values(checks[i]).reduce((a, b) => a + b, 0);
    console.log('BENCH', name, v.name, JSON.stringify({ medianUs: +median.toFixed(1), queries, counts: checks[i] }));
  }
}
try {
  await mkdir(join(base, 'a', 'b', 'c'), { recursive: true });
  await writeFile(
    entry,
    `import {defineChildren} from '${import.meta.resolve(
      'alemonjs'
    )}';const config={};export const use=api=>config.apiRouter=api;export default defineChildren({register:()=>config})`
  );
  await writeFile(join(base, 'a', 'b', 'c', 'index.js'), 'export const GET=ctx=>ctx.body="ok"');
  await writeFile(join(root, 'package.json'), '{"type":"module"}');

  const call = async () => {
    assert.equal((await apiRouter.dispatch(context, route, loader)).status, 200);
  };
  await bench('missing', async () => assert.equal((await apiRouter.dispatch(context, '/no-route', loader)).status, 404));
  await bench('bare', call);
  const mw = 'export default async (_,next)=>next()';
  await writeFile(join(base, '_middleware.js'), mw);
  await bench('discover', () => assert.equal(discover(entry, route).status, 200));
  await bench('one', call);
  select = (await import(pathToFileURL(entry).href)).use;
  select(apiRouter);
  await app.run(() => loadChildren(entry, 'api-bench'));
  const routes = router.routes();
  server = new Koa().use((ctx, next) => app.run(() => routes(ctx, next))).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/apps/api-bench/api' + route;
  const headers = { Authorization: 'Bearer ' + (await consoleSession()) };
  await bench('http', async () => assert.equal(await (await fetch(url, { headers })).text(), 'ok'), 100);
  for (const dir of ['a', 'a/b', 'a/b/c']) await writeFile(join(base, dir, '_middleware.js'), mw);
  await bench('four', call, 100);
  assert.equal(context.hit, true);
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  await app.dispose();
  await shutdownLogger();
  await rm(root, { recursive: true, force: true });
}

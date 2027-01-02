import {
  generationStats,
  getAppGeneration,
  importAppFile,
  prepareAppGeneration,
  releaseAppGeneration,
  retainGeneration
} from '../lib/application/runtime/load-modules/app-import.js';
import { withAppContext } from '../lib/application/runtime/app-context.js';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import module from 'node:module';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test, { after } from 'node:test';
import Koa from 'koa';
import { loadAppPackage, reloadAppPackage, unloadAppPackage, shutdownLogger } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
import router from '../lib/application/runtime/http/routers/router.js';
import { consoleSession } from './console-session.mjs';

after(() => shutdownLogger());
const stress = process.env.ALEMON_API_STRESS === '1';
const count = stress ? 64 : 3;
const rounds = stress ? 10 : 2;

test('external API dependencies refresh and waiting requests cannot enter a retired handler', { skip: !module.registerHooks, timeout: 120000 }, async t => {
  const modules = fileURLToPath(new URL('../node_modules/', import.meta.url));
  await mkdir(modules, { recursive: true });
  const root = await mkdtemp(join(modules, 'api-host-'));
  const name = basename(root).toLowerCase() + '-plugin';
  const host = join(modules, name);
  const external = join(root, 'external');
  const dir = join(external, 'route', 'api');
  await mkdir(host);
  t.after(async () => {
    await rm(host, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(dir, { recursive: true });
  await writeFile(join(host, 'package.json'), JSON.stringify({ type: 'module', main: './index.js' }));
  await writeFile(join(external, 'package.json'), '{"type":"module"}');
  await writeFile(
    join(host, 'index.js'),
    `
 import {createApiRouter} from '${import.meta.resolve('alemonjs/router')}';
 import {defineChildren} from '${import.meta.resolve('alemonjs')}';
 export default defineChildren({register:()=>createApiRouter('${pathToFileURL(join(external, 'index.js')).href}')});
 `
  );
  const key = Symbol.for(name);
  const shared = (globalThis[key] = { calls: 0 });
  t.after(() => Reflect.deleteProperty(globalThis, key));
  const state = `globalThis[Symbol.for('${name}')]`;
  const switchGuard = async version => {
    const label = version % 2 ? 'B' : 'A';
    const target = join(root, 'releases', label);
    await mkdir(target, { recursive: true });
    await writeFile(join(target, 'version.mjs'), 'export const current=' + version);
    await writeFile(
      join(target, 'guard.mjs'),
      `
      import {current} from './version.mjs';
      export default async (ctx,next)=>{
        ctx.set('X-Version','${label}'+current);
        if(ctx.query.wait) await ${state}.wait();
        next();next();
      }
    `
    );
    const logical = join(dir, '_middleware.js');
    await rm(logical, { force: true });
    await symlink(join(target, 'guard.mjs'), logical, 'file');
  };
  await writeFile(join(external, 'late.mjs'), "export const key=new URL(import.meta.url).searchParams.get('__alemonjs_app_generation')");
  const header = version => (version % 2 ? 'B' : 'A') + version;
  await writeFile(
    join(dir, 'version.js'),
    `
 import {version} from '../../version.js';
 export async function GET(ctx){
   ${state}.calls++;
   if(ctx.query.running){
     await ${state}.wait();
     const {key}=await import('../../late.mjs');
     if(!key || key!==new URL(import.meta.url).searchParams.get('__alemonjs_app_generation')) throw Error('lost generation');
   }
   await new Promise(resolve=>setImmediate(resolve));
   ctx.body=String(version);
 }
 `
  );
  const update = v => writeFile(join(external, 'version.js'), 'export const version=' + v);
  const app = createTestApp();
  t.after(() => app.dispose());
  await update(0);
  await switchGuard(0);
  await app.run(() => loadAppPackage(name));
  const routes = router.routes();
  const server = new Koa().use((ctx, next) => app.run(() => routes(ctx, next))).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port + '/apps/' + name + '/api/version';
  const token = await consoleSession();
  const get = async (query = '') => {
    const response = await fetch(url + query, { headers: { Authorization: 'Bearer ' + token } });
    return [response.status, response.headers.get('X-Version'), await response.text()];
  };
  const check = async version => {
    const before = shared.calls;
    const responses = await Promise.all(Array.from({ length: count }, () => get()));
    for (const result of responses) assert.deepEqual(result, [200, header(version), String(version)]);
    assert.equal(shared.calls, before + count);
  };
  await check(0);
  // Exercise the actual HTTP status mapping with an already warm module.
  for (const status of [503, 404]) {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    shared.wait = () => {
      entered.resolve();
      return release.promise;
    };
    const pending = get('?wait=1');
    const before = shared.calls;
    const file = join(dir, 'version.js');
    const extra = join(dir, '_middleware.mjs');
    try {
      await Promise.race([
        entered.promise,
        pending.then(() => {
          throw Error('request returned before middleware');
        })
      ]);
      if (status === 503) await writeFile(extra, 'export default () => {}');
      else await rename(file, file + '.paused');
    } finally {
      release.resolve();
    }
    const [actual, , body] = await pending;
    assert.equal(actual, status);
    assert.equal(JSON.parse(body).code, status);
    assert.equal(shared.calls, before);
    if (status === 503) await rm(extra);
    else await rename(file + '.paused', file);
  }
  const guard = join(root, 'releases', 'A', 'guard.mjs');
  const endpoint = join(dir, 'version.js');
  const original = await readFile(endpoint, 'utf8');
  const guardCode = await readFile(guard, 'utf8');
  const blocked = async () => {
    const before = shared.calls;
    const responses = await Promise.all(Array.from({ length: count }, () => get()));
    for (const [status, , body] of responses) {
      assert.equal(status, 503);
      assert.equal(JSON.parse(body).code, 503);
    }
    assert.equal(shared.calls, before);
  };
  // An invalid link and a changed target both block a previously warm endpoint.
  await rename(guard, guard + '.paused');
  await blocked();
  await rename(guard + '.paused', guard);
  await writeFile(guard, guardCode + '\n// edited');
  await blocked();
  await writeFile(guard, guardCode);
  await writeFile(endpoint, original.replace('String(version)', "'new'"));
  await blocked();
  await app.run(() => reloadAppPackage(name));
  assert.deepEqual(await get(), [200, header(0), 'new']);
  await writeFile(endpoint, original);
  await blocked();
  await app.run(() => reloadAppPackage(name));
  await check(0);
  for (let i = 1; i <= rounds + 1; i++) {
    const unload = i > rounds;
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    let arrivals = 0;
    shared.wait = () => {
      if (++arrivals === count + 1) entered.resolve();
      return release.promise;
    };
    const before = shared.calls;
    const pending = Promise.all(Array.from({ length: count }, () => get('?wait=1')));
    const running = get('?running=1');
    const timer = setTimeout(() => entered.reject(Error('requests did not reach the barrier: ' + arrivals)), 15000);
    try {
      await Promise.race([
        entered.promise,
        pending.then(() => {
          throw Error('unexpected early response');
        })
      ]);
      if (unload) await app.run(() => unloadAppPackage(name));
      else {
        await update(i);
        await switchGuard(i);
        await app.run(() => reloadAppPackage(name));
      }
      const stats = generationStats();
      assert.equal(stats.generations, unload ? 1 : 2);
      assert.equal(stats.retired, 1);
      assert.ok(stats.users >= count + 1);
    } finally {
      clearTimeout(timer);
      release.resolve();
    }
    const previous = String(i - 1);
    assert.deepEqual(await running, [200, header(i - 1), previous]);
    for (const [status] of await pending) assert.equal(status, unload ? 410 : 503);
    assert.equal(shared.calls, before + 1);
    const stats = generationStats();
    assert.equal(stats.generations, unload ? 0 : 1);
    assert.equal(stats.users, 0);
    assert.equal(stats.retired, 0);
    if (!unload) await check(i);
    else assert.equal(stats.directories, 0);
  }
  t.diagnostic('reloads=' + (rounds + 2) + ' unloads=1 revisionBlocks=' + 4 * count + ' blocked=' + (rounds + 1) * count + ' completed=' + shared.calls);
});

test('generation ownership survives callback rejection and isolates same-name apps', { skip: !module.registerHooks }, async t => {
  const first = createTestApp();
  const second = createTestApp();
  t.after(() => first.dispose());
  t.after(() => second.dispose());
  const name = 'same-name';
  const prepare = () => prepareAppGeneration(name, process.cwd());
  first.run(prepare);
  assert.equal(generationStats().generations, 0);
  first.run(() => prepare()());
  second.run(() => prepare()());
  const old = first.run(() => getAppGeneration(name));
  const gate = Promise.withResolvers();
  assert.equal(
    first.run(() => withAppContext(name, () => gate.promise)),
    gate.promise
  );
  first.run(() => {
    prepare()();
    releaseAppGeneration(name, old);
    assert.ok(getAppGeneration(name));
    assert.throws(
      () =>
        withAppContext(name, () => {
          throw Error('sync');
        }),
      /sync/
    );
  });
  assert.deepEqual(generationStats(), { generations: 3, directories: 3, retired: 1, users: 1 });
  await second.dispose();
  assert.equal(generationStats().generations, 2);
  const release = retainGeneration(old);
  gate.reject(Error('async'));
  await assert.rejects(gate.promise, /async/);
  assert.equal(generationStats().users, 1);
  release();
  release();
  assert.equal(retainGeneration(old), undefined);
  assert.equal(generationStats().generations, 1);
  await first.dispose();
  assert.deepEqual(generationStats(), { generations: 0, directories: 0, retired: 0, users: 0 });
});

test('pending imports hold a retired generation until evaluation succeeds or fails', { skip: !module.registerHooks }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'api-import-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const app = createTestApp();
  t.after(() => app.dispose());
  const entry = join(root, 'entry.mjs');
  await writeFile(join(root, 'dep.mjs'), "export const key=new URL(import.meta.url).searchParams.get('__alemonjs_app_generation')");
  for (const fail of [false, true]) {
    await writeFile(entry, "export const {key}=await import('./dep.mjs');" + (fail ? "throw Error('evaluation failed')" : ''));
    await app.run(async () => {
      prepareAppGeneration('pending', root)();
      const id = getAppGeneration('pending');
      const promise = importAppFile(entry, id);
      releaseAppGeneration('pending', id);
      assert.equal(generationStats().retired, 1);
      if (fail) await assert.rejects(promise, /evaluation failed/);
      else assert.equal((await promise).key, id);
      assert.equal(generationStats().generations, 0);
    });
  }
});

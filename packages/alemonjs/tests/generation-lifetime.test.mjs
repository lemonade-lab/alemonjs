import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import module from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import Koa from 'koa';
import { getCurrentEvent, getCurrentAppName, createBackgroundRunner, loadAppPackage, reloadAppPackage, unloadAppPackage, shutdownLogger } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
import {
  generationStats,
  prepareAppGeneration,
  releaseAppGeneration,
  getAppGeneration,
  importAppFile
} from '../lib/application/runtime/load-modules/app-import.js';
import { withAppContext } from '../lib/application/runtime/app-context.js';
import router from '../lib/application/runtime/http/routers/router.js';
import { consoleSession } from './console-session.mjs';

after(() => shutdownLogger());
const options = { skip: !module.registerHooks, timeout: 90000 };
let session;
const stress = process.env.ALEMON_API_STRESS === '1';
const fixture = async t => {
  const name = 'api-lifetime-' + randomUUID();
  const root = fileURLToPath(new URL('../node_modules/' + name + '/', import.meta.url));
  await mkdir(join(root, 'route/api'), { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  return { name, root };
};

test('file and explicit streams retain versions through finish, abort and stream errors', options, async t => {
  const { name, root } = await fixture(t);
  const app = createTestApp();
  t.after(() => app.dispose());
  const state = 'globalThis[' + JSON.stringify(name) + ']';
  const ctrl = (globalThis[name] = {});
  t.after(() => {
    Reflect.deleteProperty(globalThis, name);
  });
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  await writeFile(
    join(root, 'index.js'),
    `
 import {defineChildren} from '${import.meta.resolve('alemonjs')}';
 import Router from '${import.meta.resolve('@koa/router')}';
 import {send} from './send.js';
 const koaRouter=new Router();
 koaRouter.get('/api/explicit',send);
 export default defineChildren({register:()=>({koaRouter})})`
  );
  await writeFile(join(root, 'route/api/file.js'), "export {send as GET} from '../../send.js'");
  await writeFile(
    join(root, 'send.js'),
    `
 import {Readable} from 'node:stream';
 import {v} from './v.js';
 export function send(ctx){
 const wait=${state}.wait;
 if(ctx.query.manual){
 ctx.status=200;
 ctx.respond=false;
 ctx.res.write(String(v)+',');
 wait.then(async()=>ctx.res.end(String((await import('./v.js')).v)));
 return;
 }
 if(ctx.query.web){
 const stream=new ReadableStream({
 async start(controller){
 controller.enqueue(Buffer.from(String(v)+','));
 await wait;
 controller.enqueue(Buffer.from(String((await import('./v.js')).v)));
 controller.close();
 }
 });
 ctx.body=ctx.query.web==='response'?new Response(stream):stream;
 return;
 }
 ctx.body=Readable.from((async function*(){
 yield String(v)+',';
 await wait;
 if(ctx.query.fail)throw Error('intentional stream error');
 yield String((await import('./v.js')).v);
 })());
 }`
  );
  const update = i => writeFile(join(root, 'v.js'), 'export const v=' + i);
  await update(0);
  await app.run(() => loadAppPackage(name));
  const routes = router.routes();
  const koa = new Koa();
  koa.silent = true;
  const server = koa.use((ctx, next) => app.run(() => routes(ctx, next))).listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(r => server.close(r));
  });
  await once(server, 'listening');
  const headers = { Authorization: 'Bearer ' + (session ??= await consoleSession()) };
  const url = 'http://127.0.0.1:' + server.address().port + '/apps/' + name + '/api/';
  const waitForUsers = async expected => {
    for (let k = 0; k < 200 && generationStats().users !== expected; k++) await new Promise(r => setTimeout(r, 5));
    assert.equal(generationStats().users, expected);
  };
  const rounds = stress ? 10 : 2;
  for (let i = 1; i <= rounds + 1; i++) {
    await update(i);
    await app.run(() => reloadAppPackage(name));
    const backgroundGate = Promise.withResolvers();
    const id = app.run(() => getAppGeneration(name));
    const late = app.run(() =>
      withAppContext(name, () =>
        createBackgroundRunner(async fail => {
          await backgroundGate.promise;
          if (fail) throw Error('retired task rejected');
          return (await importAppFile(join(root, 'v.js'), id)).v;
        })
      )
    );
    const orphan = app.run(() => withAppContext(name, () => createBackgroundRunner(() => new Promise(() => {}))));
    const gate = Promise.withResolvers();
    ctrl.wait = gate.promise;
    const n = stress ? 48 : 24;
    const query = j => {
      if (j % 3 === 2) return '?fail=1';
      if (j % 24 === 0 || j % 24 === 9) return '?manual=1';
      if (j % 24 === 3 || j % 24 === 6) return '?web=stream';
      if (j % 24 === 12 || j % 24 === 15) return '?web=response';
      return '';
    };
    const responses = await Promise.all(
      Array.from({ length: n }, (_, j) =>
        fetch(url + (j % 2 ? 'file' : 'explicit') + query(j), {
          headers,
          signal: AbortSignal.timeout(15000)
        })
      )
    );
    let result, rejected;
    try {
      for (const res of responses) assert.equal(res.status, 200);
      if (i === rounds + 1) await app.run(() => unloadAppPackage(name));
      else {
        await update(i + 1);
        await app.run(() => reloadAppPackage(name));
      }
      assert.equal(generationStats().retired, 1);
      for (let j = 1; j < n; j += 3) await responses[j].body.cancel();
      result = late(false);
      rejected = assert.rejects(late(true), /retired task rejected/);
      const expected = n - n / 3 + 2;
      if (global.gc) {
        for (let j = 0; j < 32; j++) orphan();
        for (let k = 0; k < 40 && generationStats().users > expected; k++) {
          await new Promise(resolve => setTimeout(resolve, 1));
          global.gc();
        }
      }
      await waitForUsers(expected);
    } finally {
      gate.resolve();
    }
    await Promise.all(
      responses.map(async (res, j) => {
        if (j % 3 === 0) assert.equal(await res.text(), i + ',' + i);
        if (j % 3 === 2) await assert.rejects(res.text());
      })
    );
    // Only the two delayed callbacks can still own this retired generation.
    await waitForUsers(2);
    assert.equal(generationStats().retired, 1);
    backgroundGate.resolve();
    assert.equal(await result, i);
    await rejected;
    await waitForUsers(0);
    assert.equal(generationStats().retired, 0);
  }
  assert.equal(generationStats().generations, 0);
});

test('delayed and nested background runners use their original generation', options, async t => {
  const { name, root } = await fixture(t);
  const app = createTestApp();
  t.after(() => app.dispose());
  await app.run(async () => {
    const activate = () => prepareAppGeneration(name, root)();
    const initial = withAppContext(name, () => createBackgroundRunner(() => generationStats().users));
    activate();
    assert.equal(initial(), 0);
    const id = getAppGeneration(name);
    await writeFile(join(root, 'dep.mjs'), "export const key=new URL(import.meta.url).searchParams.get('__alemonjs_app_generation')");
    await writeFile(join(root, 'entry.mjs'), "export const late=async()=> (await import('./dep.mjs')).key");
    const { late } = await importAppFile(join(root, 'entry.mjs'), id);
    const make = withAppContext(name, () => createBackgroundRunner(() => createBackgroundRunner(late)));
    activate();
    assert.equal(generationStats().generations, 1);
    const run = make();
    const batch = Array.from({ length: stress ? 5000 : 3 }, () => run());
    assert.equal(generationStats().retired, 1);
    assert.ok((await Promise.all(batch)).every(key => key === id));
    assert.equal(generationStats().generations, 1);
    assert.equal(generationStats().users, 0);
    const deferred = withAppContext(name, () =>
      createBackgroundRunner(() => ({
        then(resolve) {
          resolve([getCurrentAppName(), getCurrentEvent()]);
        }
      }))
    );
    const check = await app.runHandler(
      async () => {
        assert.deepEqual(await deferred(), [name, undefined]);
      },
      app.events.privateMessage({ userId: 'test' }),
      'another'
    );
    assert.deepEqual(check.errors, []);
    releaseAppGeneration(name, getAppGeneration(name));
    assert.equal(await run(), id);
    assert.equal(generationStats().generations, 0);
  });
});

test('native unhandled rejections stay observable and handled ones remain silent', options, () => {
  const script = `
 import {withAppContext} from './lib/application/runtime/app-context.js';
 import {prepareAppGeneration,generationStats} from './lib/application/runtime/load-modules/app-import.js';
 import assert from 'node:assert/strict';
 const events=[];
 process.on('unhandledRejection',(reason,promise)=>events.push([reason.message,promise]));
 prepareAppGeneration('errors',process.cwd())();
 const ignored=withAppContext('errors',()=>Promise.reject(Error('ignored')));
 const handled=withAppContext('errors',async()=>{throw Error('handled')});
 await assert.rejects(handled,/handled/);
 const gate=Promise.withResolvers();
 assert.equal(withAppContext('errors',()=>gate.promise),gate.promise);
 gate.reject(Error('later'));
 await new Promise(r=>setImmediate(r));
 assert.equal(events.length,2);
 assert.equal(events[0][1],ignored);
 assert.equal(events[1][1],gate.promise);
 assert.equal(generationStats().users,0);
 `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
});

test('thenables are adopted once and retain the version through nested resolution and failure', options, async t => {
  const app = createTestApp();
  t.after(() => app.dispose());
  await app.run(async () => {
    const name = 'thenables';
    prepareAppGeneration(name, process.cwd())();
    const gate = Promise.withResolvers();
    let reads = 0,
      calls = 0;
    const source = {
      get then() {
        reads++;
        return function (resolve, reject) {
          assert.equal(this, source);
          calls++;
          resolve(gate.promise);
          reject(Error('late'));
        };
      }
    };
    const result = withAppContext(name, () => source);
    const failed = withAppContext(name, () => ({
      then() {
        throw Error('failed');
      }
    }));
    const getter = withAppContext(name, () => ({
      get then() {
        throw Error('getter');
      }
    }));
    releaseAppGeneration(name, getAppGeneration(name));
    assert.equal(generationStats().retired, 1);
    await Promise.all([assert.rejects(failed, /failed/), assert.rejects(getter, /getter/)]);
    assert.equal(generationStats().users, 1);
    gate.resolve(42);
    assert.deepEqual(await Promise.all([result, result]), [42, 42]);
    assert.deepEqual([reads, calls], [1, 1]);
    assert.equal(generationStats().generations, 0);
  });
});

test('one native promise can hold multiple retiring generations without swallowing rejection', options, async t => {
  const app = createTestApp();
  t.after(() => app.dispose());
  await app.run(async () => {
    for (const reject of [false, true]) {
      const names = ['first', 'second'];
      for (const name of names) prepareAppGeneration(name, process.cwd())();
      const gate = Promise.withResolvers();
      const n = stress ? 10000 : 6;
      const shared = Object.freeze(gate.promise);
      for (let i = 0; i < n; i++)
        assert.equal(
          withAppContext(names[i % 2], () => shared),
          shared
        );
      for (const name of names) releaseAppGeneration(name, getAppGeneration(name));
      assert.equal(generationStats().retired, 2);
      assert.equal(generationStats().users, names.length);
      if (reject) {
        gate.reject(Error('shared rejection'));
        await assert.rejects(shared, /shared rejection/);
      } else {
        gate.resolve(123);
        assert.equal(await shared, 123);
      }
      assert.deepEqual(generationStats(), { users: 0, retired: 0, generations: 0, directories: 0 });
    }
  });
});

test('bounded API module reuse rechecks files after eviction, replacement and reload', options, async t => {
  const { name, root } = await fixture(t);
  const app = createTestApp();
  t.after(() => app.dispose());
  const dir = join(root, 'route/api');
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  await writeFile(
    join(root, 'index.js'),
    `import {defineChildren} from '${import.meta.resolve('alemonjs')}';import {createApiRouter} from '${import.meta.resolve(
      'alemonjs/router'
    )}';export default defineChildren({register:()=>createApiRouter(import.meta.url,{moduleCache:true})})`
  );
  const update = i => writeFile(join(dir, i + '.js'), 'export const GET=ctx=>{ctx.body="' + i + '"}');
  for (let i = 0; i < 130; i++) await update(i);
  await app.run(() => loadAppPackage(name));
  await app.run(() => reloadAppPackage(name));
  const routes = router.routes();
  const server = new Koa().use((ctx, next) => app.run(() => routes(ctx, next))).listen(0, '127.0.0.1');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(r => server.close(r));
  });
  await once(server, 'listening');
  const headers = { Authorization: 'Bearer ' + (session ??= await consoleSession()) };
  const url = 'http://127.0.0.1:' + server.address().port + '/apps/' + name + '/api/';
  const request = async (i, status = 200, expected = String(i)) => {
    const res = await fetch(url + i, { headers });
    const body = await res.text();
    assert.equal(res.status, status);
    if (status === 200) assert.equal(body, expected);
  };
  let imports = 0;
  const hook = module.registerHooks({
    resolve(specifier, context, next) {
      if (specifier.includes(name + '/route/api/0.js')) imports++;
      return next(specifier, context);
    }
  });
  t.after(() => hook.deregister());
  await request(0);
  assert.ok(imports > 0);
  const cold = imports;
  await request(0);
  assert.equal(imports, cold);
  for (let i = 1; i < 130; i++) await request(i);
  await request(0);
  assert.ok(imports > cold);
  await writeFile(join(dir, '0.js'), "export const GET=ctx=>{ctx.body='replacement'}");
  await request(0, 503);
  await app.run(() => reloadAppPackage(name));
  await request(0, 200, 'replacement');
  await writeFile(join(dir, '0.js'), "export const GET=ctx=>{ctx.body=new URL(import.meta.url).searchParams.get('variant')}");
  let variant;
  const resolver = module.registerHooks({
    resolve(specifier, context, next) {
      const resolved = next(specifier, context);
      if (!resolved.url.includes(name + '/route/api/0.js')) return resolved;
      const target = new URL(resolved.url);
      target.searchParams.set('variant', variant);
      return { ...resolved, url: target.href };
    }
  });
  t.after(() => resolver.deregister());
  for (const registration of ['', 'register:()=>createApiRouter(import.meta.url,{moduleCache:false})']) {
    await writeFile(
      join(root, 'index.js'),
      `import {defineChildren} from '${import.meta.resolve('alemonjs')}';import {createApiRouter} from '${import.meta.resolve(
        'alemonjs/router'
      )}';export default defineChildren({${registration}})`
    );
    await app.run(() => reloadAppPackage(name));
    for (variant of ['a', 'b', 'a']) await request(0, 200, variant);
  }
  await rm(join(dir, '0.js'));
  await request(0, 404);
  await app.run(() => unloadAppPackage(name));
  assert.equal(generationStats().generations, 0);
});

test('an unreachable pending promise eventually releases all retired generations without dropping live tasks', options, () => {
  const script = `
 import assert from 'node:assert/strict';
 import {setImmediate as tick} from 'node:timers/promises';
 import {withAppContext} from './lib/application/runtime/app-context.js';
 import {prepareAppGeneration,getAppGeneration,releaseAppGeneration,generationStats} from './lib/application/runtime/load-modules/app-import.js';
 const mount=()=>prepareAppGeneration('gc',process.cwd())();
 const unload=()=>releaseAppGeneration('gc',getAppGeneration('gc'));
 mount();
 const live=Promise.withResolvers();
 const survivor=withAppContext('gc',()=>live.promise);
 const refs=[];
 function abandon(){
   const promise=new Promise(()=>{});
   refs.push(new WeakRef(promise));
   for(let j=0;j<3;j++)withAppContext('gc',()=>promise);
 }
 for(let i=0;i<${stress ? 1000 : 50};i++){
   mount();
   abandon();
   unload();
 }
 assert.ok(generationStats().retired>1);
 for(let attempt=0;attempt<60 && generationStats().users!==1;attempt++){
   await tick();
   global.gc();
   await tick();
 }
 assert.equal(refs.filter(ref=>ref.deref()).length,0);
 assert.deepEqual(generationStats(),{generations:1,directories:1,users:1,retired:1});
 live.resolve(42);
 assert.equal(await survivor,42);
 assert.deepEqual(generationStats(),{generations:0,directories:0,users:0,retired:0});
 `;
  const child = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', script], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
    timeout: 30000
  });
  assert.equal(child.status, 0, child.stderr);
});

test('cross-generation promises keep identity and only the original rejection can be unhandled', options, () => {
  const script = `
 import assert from 'node:assert/strict';
 import {setImmediate as tick} from 'node:timers/promises';
 import {withAppContext} from './lib/application/runtime/app-context.js';
 import {prepareAppGeneration,getAppGeneration,releaseAppGeneration,generationStats} from './lib/application/runtime/load-modules/app-import.js';
 const errors=[];
 process.on('unhandledRejection',(err,promise)=>errors.push([err.message,promise]));
 const mount=()=>prepareAppGeneration('cross',process.cwd())();
 const early=Promise.withResolvers();
 mount();
 for(let i=0;i<10000;i++) assert.equal(withAppContext('cross',()=>early.promise),early.promise);
 assert.equal(generationStats().users,1);
 const completed=Promise.resolve(42);
 const ignored=Promise.withResolvers();
 const handled=Promise.withResolvers();
 handled.promise.catch(()=>{});
 mount();
 const original=[early.promise,completed,ignored.promise,handled.promise];
 const result=original.map(p=>withAppContext('cross',()=>p));
 releaseAppGeneration('cross',getAppGeneration('cross'));
 const users=generationStats().users;
 early.resolve(7);
 handled.reject(Error('handled'));
 ignored.reject(Error('ignored'));
 await tick();
 assert.deepEqual(errors.map(([msg])=>msg),['ignored']);
 assert.equal(errors[0][1],ignored.promise);
 original.forEach((p,i)=>assert.equal(p,result[i]));
 assert.equal(users,4);
 assert.equal(generationStats().generations,0);
 `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('../', import.meta.url), encoding: 'utf8', timeout: 15000 });
  assert.equal(child.status, 0, child.stderr);
});

test('ESM reload sees the caller while evaluating but releases event and execution stores', options, () => {
  const child = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(new URL('./reload-event-memory.mjs', import.meta.url))], {
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, LOG_LEVEL: 'off', LOG_FILE: 'false' }
  });
  assert.equal(child.status, 0, child.stderr?.slice(-1200));
  assert.match(child.stdout, /RELOAD_GC \d+ 0/);
});

test('scoped observation drops unrelated history, retains callback results and releases unobserved external promises after GC', options, () => {
  const script = `
 import assert from 'node:assert/strict';
 import { setImmediate as tick } from 'node:timers/promises';
 import {withAppContext} from './lib/application/runtime/app-context.js';
 import {prepareAppGeneration,getAppGeneration,releaseAppGeneration,generationStats} from './lib/application/runtime/load-modules/app-import.js';
 const name='scoped';
 prepareAppGeneration(name,process.cwd())();
 await tick();
 let external=Promise.resolve(1);
 const completed=withAppContext(name,()=>Promise.resolve(2));
 assert.equal(withAppContext(name,()=>completed),completed);
 assert.equal(generationStats().users,0);
 for(let i=0;i<10000;i++) assert.equal(withAppContext(name,()=>external),external);
 const live=Promise.withResolvers();
 assert.equal(withAppContext(name,()=>live.promise),live.promise);
 releaseAppGeneration(name,getAppGeneration(name));
 assert.equal(generationStats().users,2);
 external=null;
 for(let i=0;i<60&&generationStats().users>1;i++){await tick();global.gc();await tick()}
 assert.equal(generationStats().users,1);
 live.resolve(3);
 assert.equal(await live.promise,3);
 assert.equal(generationStats().generations,0);
 `;
  const child = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', script], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, ALEMON_PROMISE_OBSERVATION: 'scoped' }
  });
  assert.equal(child.status, 0, child.stderr);
});

test('an already settled singleton from before activation holds at most one reference per version until GC', options, () => {
  const script = `
    import assert from 'node:assert/strict';
    import { setImmediate as tick } from 'node:timers/promises';
    import { withAppContext } from './lib/application/runtime/app-context.js';
    import { prepareAppGeneration, getAppGeneration, releaseAppGeneration, generationStats } from './lib/application/runtime/load-modules/app-import.js';
    let shared = Object.freeze(Promise.resolve(1));
    const name = 'singleton';
    const versions = process.env.ALEMON_API_STRESS === '1' ? 100 : 5;
    for (let i = 1; i <= versions; i++) {
      prepareAppGeneration(name, process.cwd())();
      for (let j = 0; j < 1000; j++) assert.equal(withAppContext(name, () => shared), shared);
      releaseAppGeneration(name, getAppGeneration(name));
      assert.equal(generationStats().users, i);
      assert.equal(generationStats().retired, i);
      await tick();
    }
    shared = null;
    for (let i = 0; i < 60 && generationStats().users; i++) {
      await tick();
      global.gc();
      await tick();
    }
    assert.deepEqual(generationStats(), { users: 0, retired: 0, generations: 0, directories: 0 });
  `;
  const child = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', script], {
    cwd: new URL('../', import.meta.url),
    encoding: 'utf8',
    timeout: 30000
  });
  assert.equal(child.status, 0, child.stderr);
});

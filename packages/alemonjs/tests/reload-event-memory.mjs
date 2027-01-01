// Separate process so no test harness or outer async resource owns the events.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { loadAppPackage, reloadAppPackage, unloadAppPackage, shutdownLogger } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
import { withEventContext, getCurrentEvent } from '../lib/application/runtime/hook-event-context.js';
import { withEventMounts, withoutEventMounts, isEventMountCurrent } from '../lib/application/runtime/event-mounts.js';
import { captureEventMounts } from '../lib/application/runtime/store.js';
import { runtimeExecution } from '../lib/common/runtime-scope.js';

assert.ok(global.gc);
const name = 'api-memory-' + randomUUID();
const root = fileURLToPath(new URL('../node_modules/' + name + '/', import.meta.url));
const count = process.env.ALEMON_API_STRESS === '1' ? 100 : 10;
const refs = [];
const app = createTestApp();
const checks = (globalThis[name] = []);
await mkdir(root);
try {
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  const phases = ['factory', 'onCreated', 'register', 'onMounted', 'onReady', 'onDispose', 'unMounted'];
  for (const phase of phases) {
    await writeFile(
      join(root, phase + '.js'),
      `
      import { getCurrentEvent } from '${import.meta.resolve('alemonjs')}';
      await new Promise(resolve => setImmediate(resolve));
      globalThis['${name}'].phases.push(['${phase}', getCurrentEvent()?.id]);
    `
    );
  }
  checks.phases = [];
  await writeFile(
    join(root, 'index.js'),
    `
 import assert from 'node:assert/strict';
 import {AsyncResource} from 'node:async_hooks';
 import {defineChildren,getCurrentEvent,getCurrentAppName,getCurrentNext,reloadAppPackage} from '${import.meta.resolve('alemonjs')}';
 if(getCurrentEvent()){
   globalThis['${name}'].resource ??= new AsyncResource('borrowed-mount');
   await new Promise(r=>setImmediate(r));
   globalThis['${name}'].nested();
   global.gc();
   await assert.rejects(reloadAppPackage('${name}'),/Reentrant application package operation/);
   globalThis['${name}'].push([getCurrentEvent()?.id,getCurrentAppName(),typeof getCurrentNext()]);
 }
 export default defineChildren(async () => {
   if(!getCurrentEvent()) return {};
   await import('./factory.js');
   return {
     onCreated: async () => {await import('./onCreated.js')},
     register: async () => {await import('./register.js'); return {}},
     onMounted: async () => {await import('./onMounted.js')},
     onReady: async () => {await import('./onReady.js')},
     onDispose: async () => {await import('./onDispose.js')},
     unMounted: async () => {await import('./unMounted.js')}
   };
 })`
  );
  // Restoring a live borrow after nested execution must not pin its event.
  checks.nested = () => {
    const caller = runtimeExecution.getStore();
    assert.ok(caller);
    runtimeExecution.run(undefined, () => assert.equal(runtimeExecution.getStore(), undefined));
    assert.equal(runtimeExecution.getStore(), caller);
  };
  await app.run(() => loadAppPackage(name));
  let firstSnapshot;
  async function reload(i) {
    const event = { id: i, payload: Buffer.alloc(262144, i) };
    const execution = { pending: new Set(), errors: [], reasons: [], event };
    refs.push(new WeakRef(event), new WeakRef(execution));
    await app.run(() =>
      runtimeExecution.run(execution, () =>
        withEventContext(
          event,
          () => {},
          async () => {
            await withEventMounts(() => {
              firstSnapshot ??= new WeakRef(captureEventMounts());
              return reloadAppPackage(name);
            });
            assert.equal(getCurrentEvent(), event);
            assert.equal(runtimeExecution.getStore(), execution);
          },
          { appName: 'caller' }
        )
      )
    );
  }
  for (let i = 0; i < count; i++) await reload(i);
  assert.deepEqual(
    [...checks],
    Array.from({ length: count }, (_, i) => [i, name, 'function'])
  );
  const stale = () => checks.resource.runInAsyncScope(() => isEventMountCurrent(name));
  assert.equal(stale(), false);
  app.run(() => withEventMounts(() => {}, true));
  for (let i = 0; i < 6; i++) {
    await tick();
    global.gc();
  }
  assert.equal(firstSnapshot.deref(), undefined);
  assert.equal(stale(), false);
  checks.resource.runInAsyncScope(() => {
    const current = () => isEventMountCurrent(name);
    assert.equal(withEventMounts(current), false);
    assert.equal(withEventMounts(current, true), true);
    assert.equal(current(), false);
    assert.equal(withoutEventMounts(current), true);
    assert.throws(
      () =>
        withoutEventMounts(() => {
          throw new Error('nested exit');
        }),
      /nested exit/
    );
    assert.equal(current(), false);
  });
  checks.resource.emitDestroy();
  assert.equal(isEventMountCurrent(name), true);
  await app.run(() => unloadAppPackage(name));
  assert.deepEqual(
    checks.phases,
    Array.from({ length: count }, (_, i) => phases.map((phase, j) => [phase, j < 5 ? i : i + 1 < count ? i + 1 : undefined])).flat()
  );
} finally {
  await app.dispose();
  Reflect.deleteProperty(globalThis, name);
  await shutdownLogger();
  await rm(root, { recursive: true, force: true });
}
for (let i = 0; i < 6; i++) {
  await tick();
  global.gc();
}
const survivors = refs.filter(r => r.deref()).length;
console.log('RELOAD_GC', count, survivors);
assert.equal(survivors, 0);

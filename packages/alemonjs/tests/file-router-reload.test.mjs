import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import module from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadAppPackage, reloadAppPackage, shutdownLogger, unloadAppPackage } from 'alemonjs';
import { createFileRouter } from 'alemonjs/router';
import { createTestApp } from 'alemonjs/testing';

after(() => shutdownLogger());

for (const mode of ['route', 'middleware', 'import', 'unload', 'cached', 'chain', 'throw', 'burst', 'external-reload', 'external-unload', 'external-file']) {
  test('in-flight ' + mode + ' never enters another mount of the same plugin', { skip: !module.registerHooks, timeout: 15000 }, async t => {
    const name = 'router-test-' + randomUUID();
    const modules = fileURLToPath(new URL('../node_modules/', import.meta.url));
    const dir = join(modules, name);
    await mkdir(modules, { recursive: true });
    await mkdir(dir);
    const other = await mkdtemp(join(tmpdir(), 'router-stable-'));
    const app = createTestApp();
    const calls = [];
    const external = mode.startsWith('external-');
    const unload = mode === 'unload' || mode === 'external-unload';
    let savedNext, reached;
    const forwarded = new Promise(resolve => {
      reached = resolve;
    });
    let enter, release;
    const entered = new Promise(resolve => {
      enter = resolve;
    });
    const resumed = new Promise(resolve => {
      release = resolve;
    });
    const count = mode === 'burst' ? 32 : 1;
    let arrivals = 0;
    const key = Symbol.for(name);
    globalThis[key] = {
      calls,
      reached,
      pause: next => {
        savedNext = next;
        if (++arrivals === count) enter();
        return resumed;
      }
    };
    t.after(async () => {
      release();
      try {
        await app.dispose();
      } finally {
        Reflect.deleteProperty(globalThis, key);
        await rm(dir, { recursive: true, force: true });
        await rm(other, { recursive: true, force: true });
      }
    });

    const observe = 'const { calls, pause, reached } = globalThis[Symbol.for(' + JSON.stringify(name) + ')];';
    await mkdir(join(dir, 'response'));
    await writeFile(join(dir, 'package.json'), JSON.stringify({ name, type: 'module', exports: { '.': { import: './index.js' } } }));
    await mkdir(join(other, 'response'));
    await writeFile(join(other, 'package.json'), '{"type":"module"}');
    await writeFile(join(other, 'response/res.js'), observe + "export default { select: 'message.create', current() { calls.push('stable'); reached() } };");

    const writeVersion = async version => {
      const hold = version === 1;
      await writeFile(
        join(dir, 'index.js'),
        `
        import { defineChildren } from '${import.meta.resolve('alemonjs')}';
        import { createFileRouter } from '${import.meta.resolve('alemonjs/router')}';
        ${observe}
        export default defineChildren({
          register: () => ({
            ...createFileRouter(import.meta.url),
            ${mode === 'middleware' ? 'middlewareRouter' : 'responseRouter'}: { current: [
              { handler: async () => async (event, next) => {
                calls.push('route${version}');
                if (${hold && external && mode !== 'external-file'} && event.MessageText === 'hold') return pause(next);
                if (${hold && !['import', 'chain', 'external-file'].includes(mode)} && event.MessageText === 'hold') await pause();
                if (${hold && mode === 'throw'}) throw Error('retired');
                next();
              } },
              { handler: async () => (_, next) => { calls.push('second${version}'); next(); } }
            ] }
          }),
          onEventError() { calls.push('error${version}'); },
          onEventFinished() { calls.push('finished${version}'); }
        });
      `
      );
      await writeFile(
        join(dir, 'response/res.js'),
        `
        ${observe}
        ${hold && mode === 'import' ? 'await pause();' : ''}
        export default { select: 'message.create', current: [
          async (_, next) => { calls.push('file${version}'); if (${hold && mode === 'external-file'}) return pause(next); if (${
          hold && mode === 'chain'
        }) await pause(); return true; },
          (_, next) => { calls.push('tail${version}'); next(); }
        ] };
      `
      );
    };
    if (mode === 'external-file') {
      await mkdir(join(dir, 'response/child'));
      await writeFile(
        join(dir, 'response/child/res.js'),
        observe + "export default { select: 'message.create', current(_, next) { calls.push('child'); next(); } };"
      );
    }
    await writeVersion(1);
    await app.run(() => loadAppPackage(name));
    await app.mount(createFileRouter(join(other, 'index.js')), {}, 'stable-app');
    const dispatch = text => app.dispatch(app.events.groupMessage({ text, userId: text }));
    if (mode === 'cached') {
      await dispatch('warm');
      assert.ok(calls.includes('tail1'));
      calls.length = 0;
    }
    const pending = Promise.all(Array.from({ length: count }, (_, id) => app.dispatch(app.events.groupMessage({ text: 'hold', userId: 'held-' + id }))));
    try {
      await Promise.race([entered, pending.then(() => assert.fail('message did not reach the barrier'))]);
      if (unload) {
        await app.run(() => unloadAppPackage(name));
      } else {
        await writeVersion(2);
        await app.run(() => reloadAppPackage(name));
      }
      if (external) {
        // Resume from the host, outside the original event's async resource.
        if (mode === 'external-file') savedNext();
        else app.run(() => savedNext());
        savedNext(true);
        await forwarded;
      }
    } finally {
      release();
    }
    await pending;
    const before = Array(count).fill('route1');
    if (['import', 'chain', 'external-file'].includes(mode)) before.push('second1');
    if (mode === 'chain' || mode === 'external-file') before.push('file1');
    assert.deepEqual(calls, [...before, ...Array(count).fill('stable')]);
    calls.length = 0;
    await dispatch('new');
    assert.deepEqual(
      calls,
      unload ? ['stable'] : ['route2', 'second2', 'file2', 'tail2', ...(mode === 'external-file' ? ['child'] : []), 'stable', 'finished2']
    );
  });
}

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import module from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { getRuntimeApp, loadAppPackage, reloadAppPackage, shutdownLogger, unloadAppPackage } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
import { generationStats, getAppGeneration } from '../lib/application/runtime/load-modules/app-import.js';

test('ESM reload limit reserves before disposal across scopes and survives unload', { skip: !module.registerHooks }, async t => {
  const name = 'budget-' + randomUUID();
  const dir = fileURLToPath(new URL('../node_modules/' + name + '/', import.meta.url));
  const apps = [createTestApp(), createTestApp()];
  const previous = process.env.ALEMON_APP_RELOAD_LIMIT;
  t.after(async () => {
    if (previous === undefined) Reflect.deleteProperty(process.env, 'ALEMON_APP_RELOAD_LIMIT');
    else process.env.ALEMON_APP_RELOAD_LIMIT = previous;
    for (const app of apps) await app.dispose();
    await shutdownLogger();
    await rm(dir, { recursive: true, force: true });
  });
  await mkdir(dir);
  await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
  await writeFile(join(dir, 'index.js'), `import {defineChildren} from '${import.meta.resolve('alemonjs')}';export default defineChildren({})`);
  process.env.ALEMON_APP_RELOAD_LIMIT = '2';
  for (const app of apps) await app.run(() => loadAppPackage(name));
  await apps[0].run(() => reloadAppPackage(name));
  const before = apps.map(app => app.run(() => getAppGeneration(name)));
  const results = await Promise.allSettled(apps.map(app => app.run(() => reloadAppPackage(name))));
  const rejected = results.findIndex(result => result.status === 'rejected');
  assert.ok(rejected >= 0);
  assert.equal(results[rejected].reason.code, 'ALEMON_APP_RELOAD_LIMIT');
  assert.equal(results[1 - rejected].status, 'fulfilled');
  const active = apps.map(app => app.run(() => getAppGeneration(name)));
  assert.equal(active[rejected], before[rejected]);
  assert.notEqual(active[1 - rejected], before[1 - rejected]);
  for (const app of apps) {
    await app.run(async () => {
      const current = getRuntimeApp(name);
      assert.equal(current.status, 'ready');
      for (let i = 0; i < 50; i++) await assert.rejects(reloadAppPackage(name), { code: 'ALEMON_APP_RELOAD_LIMIT' });
      assert.equal(getRuntimeApp(name), current);
      assert.equal(current.status, 'ready');
      await unloadAppPackage(name);
      await assert.rejects(loadAppPackage(name), { code: 'ALEMON_APP_RELOAD_LIMIT' });
    });
  }
  assert.equal(generationStats().generations, 0);
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import module from 'node:module';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import Koa from 'koa';
import { loadAppPackage, reloadAppPackage, unloadAppPackage, shutdownLogger } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
import router from '../lib/application/runtime/http/routers/router.js';
import { generationStats } from '../lib/application/runtime/load-modules/app-import.js';
import { consoleSession } from './console-session.mjs';

after(() => shutdownLogger());
let session;

for (const mode of ['automatic', 'message', 'combined', 'api-only']) {
  test('same-name plugin isolates message and HTTP lifecycle: ' + mode, { timeout: 30000 }, async t => {
    const name = 'combined-' + randomUUID();
    const dir = fileURLToPath(new URL('../node_modules/' + name + '/', import.meta.url));
    const messages = (globalThis[name] = []);
    const apps = [createTestApp(), createTestApp()];
    const servers = [];
    t.after(async () => {
      for (const server of servers) await new Promise(resolve => server.close(resolve));
      for (const app of apps) await app.dispose();
      Reflect.deleteProperty(globalThis, name);
      await rm(dir, { recursive: true, force: true });
    });
    await mkdir(join(dir, 'response'), { recursive: true });
    await mkdir(join(dir, 'route/api'), { recursive: true });
    const registration = {
      automatic: '',
      message: 'register:()=>createFileRouter(import.meta.url),',
      combined: 'register:()=>({...createFileRouter(import.meta.url),...createApiRouter(import.meta.url)}),',
      'api-only': 'register:()=>createApiRouter(import.meta.url),'
    }[mode];
    await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
    await writeFile(
      join(dir, 'index.js'),
      `
      import {defineChildren} from '${import.meta.resolve('alemonjs')}';
      import {createFileRouter,createApiRouter} from '${import.meta.resolve('alemonjs/router')}';
      import {v} from './version.js';
      export default defineChildren({${registration}onReady(){if(v==='broken')throw Error('combined startup failed')}});
    `
    );
    await writeFile(
      join(dir, 'response/res.js'),
      `
      import {onResponse} from '${import.meta.resolve('alemonjs')}';
      import {v} from '../version.js';
      export default onResponse(['message.create'],async()=>{globalThis['${name}'].push(v)});
    `
    );
    await writeFile(join(dir, 'route/api/_middleware.js'), "import {v} from '../../version.js';export default (ctx,next)=>{ctx.state.v=v;return next()}");
    await writeFile(join(dir, 'route/api/item.js'), "import {v} from '../../version.js';export const GET=ctx=>{ctx.body=ctx.state.v+'-'+v}");
    const change = v => writeFile(join(dir, 'version.js'), 'export const v=' + JSON.stringify(v));
    const token = await (session ??= consoleSession());
    const routes = router.routes();
    let sequence = 0;
    const verify = async (index, version, status = 200) => {
      const app = apps[index];
      const before = messages.length;
      await app.dispatch(app.events.groupMessage({ userId: String(++sequence) }));
      assert.deepEqual(messages.slice(before), status === 200 && mode !== 'api-only' ? [version] : []);
      const url = 'http://127.0.0.1:' + servers[index].address().port + '/apps/' + name + '/api/item';
      const response = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
      const body = await response.text();
      assert.equal(response.status, status);
      if (status === 200) assert.equal(body, version + '-' + version);
    };
    await change('one');
    for (const app of apps) {
      const server = new Koa().use((ctx, next) => app.run(() => routes(ctx, next))).listen(0, '127.0.0.1');
      servers.push(server);
      await once(server, 'listening');
      await app.run(() => loadAppPackage(name));
    }
    await verify(0, 'one');
    await verify(1, 'one');
    await change('two');
    if (!module.registerHooks) {
      // Unsupported refresh must fail before disposing a working mount.
      await assert.rejects(
        apps[0].run(() => reloadAppPackage(name)),
        /module\.registerHooks/
      );
      await verify(0, 'one');
      await verify(1, 'one');
      await apps[0].run(() => unloadAppPackage(name));
      await verify(0, null, 410);
      await verify(1, 'one');
      await apps[1].run(() => unloadAppPackage(name));
      assert.equal(generationStats().generations, 0);
      return;
    }
    await apps[0].run(() => reloadAppPackage(name));
    await verify(0, 'two');
    await verify(1, 'one');
    await change('broken');
    await assert.rejects(
      apps[0].run(() => reloadAppPackage(name)),
      /combined startup failed/
    );
    await verify(0, null, 500);
    await verify(1, 'one');
    await change('three');
    await apps[0].run(() => loadAppPackage(name));
    await verify(0, 'three');
    await apps[0].run(() => unloadAppPackage(name));
    await verify(0, null, 410);
    await verify(1, 'one');
    await apps[1].run(() => unloadAppPackage(name));
    assert.equal(generationStats().generations, 0);
  });
}

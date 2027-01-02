import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import process from 'node:process';
import Koa from 'koa';
import Router from '@koa/router';
import { getConfig, getRuntimeAppKoaRouters, listRuntimeAppKoaRouters, registerRuntimeApp, setRuntimeAppKoaRouters, shutdownLogger } from '../lib/index.js';
import root from '../lib/application/runtime/http/routers/router.js';

test('only isolated webhook routers receive requests without panel sessions', async t => {
  const server = new Koa().use(root.routes()).listen(0, '127.0.0.1');
  t.after(async () => {
    server.close();
    getConfig().dispose();
    await shutdownLogger();
  });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const request = async path => (await globalThis.fetch(base + path, { method: 'POST' })).status;
  const app = name =>
    registerRuntimeApp({
      name,
      kind: 'plugin',
      enabled: true,
      status: 'ready',
      rootDir: process.cwd(),
      mainPath: 'lib/index.js',
      capabilities: { httpApi: true }
    });
  const url = '/api/sample/hooks/notify';
  const path = '/api/sample/hooks/:hookId';
  const calls = [];
  const hook = new Router().post('alemonjs.public-webhook', path, ctx => {
    calls.push(ctx.params.hookId);
    ctx.status = 202;
  });
  app('sample');
  setRuntimeAppKoaRouters('sample', hook);
  assert.equal(await request(url), 403);
  app('alemonjs-sample');
  const ordinary = new Router().post(path, ctx => {
    calls.push('private');
    ctx.status = 200;
  });
  setRuntimeAppKoaRouters('alemonjs-sample', ordinary);
  assert.equal(await request(url), 403);
  assert.equal(await request('/apps/alemonjs-sample/api/sample/hooks/notify'), 401);
  setRuntimeAppKoaRouters('alemonjs-sample', [ordinary, hook]);
  assert.equal(await request(url), 202);
  const wrapper = { stack: hook.stack, routes: () => hook.routes(), allowedMethods: () => hook.allowedMethods() };
  setRuntimeAppKoaRouters('alemonjs-sample', [ordinary, wrapper]);
  assert.deepEqual(getRuntimeAppKoaRouters('alemonjs-sample'), [ordinary]);
  assert.deepEqual(getRuntimeAppKoaRouters('alemonjs-sample', true), [ordinary, wrapper]);
  assert.deepEqual(listRuntimeAppKoaRouters().find(item => item.name === 'alemonjs-sample').routers, [ordinary]);
  assert.equal(await request(url), 202);
  const [registered] = getRuntimeAppKoaRouters('alemonjs-sample');
  assert.equal(registered, ordinary);
  registered.get('/ping', ctx => { ctx.body = 'pong'; });
  assert.equal(ordinary.stack.length, 2);
  hook.post('/private', ctx => {
    ctx.status = 200;
  });
  assert.equal(await request(url), 403);
  assert.deepEqual(calls, ['notify', 'notify']);
});

import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import Koa from 'koa';
import Router from 'koa-router';
import { getConfig, registerRuntimeApp, setRuntimeAppKoaRouters, shutdownLogger } from '../lib/index.js';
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
  const request = async path => (await fetch(base + path, { method: 'POST' })).status;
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
  hook.post('/private', ctx => {
    ctx.status = 200;
  });
  assert.equal(await request(url), 403);
  assert.deepEqual(calls, ['notify']);
});

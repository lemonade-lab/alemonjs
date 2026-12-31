import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import Koa from 'koa';
import { mount } from './role-fixture.mjs';
test('plugin-declared permissions, isolated member login, stale saves and revocation', async t => {
  const root = mkdtempSync(join(tmpdir(), 'roles-'));
  process.env.CFG_PATH = join(root, 'test.yaml');
  writeFileSync(process.env.CFG_PATH, 'apps: []\n');
  const { consoleSession } = await import('./console-session.mjs');
  const { default: router } = await import('../lib/application/runtime/http/routers/router.js');
  const server = new Koa().use(router.routes()).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.close();
    const core = await import('alemonjs');
    core.getConfig().dispose();
    await core.shutdownLogger();
    rmSync(root, { recursive: true, force: true });
  });
  let beforeWrite;
  await mount(root, 'sample', () => beforeWrite?.());
  await mount(root, 'other');
  const admin = 'Bearer ' + (await consoleSession());
  const url = 'http://127.0.0.1:' + server.address().port;
  const send = (path, headers, body) =>
    fetch(url + path, { method: body ? 'POST' : 'GET', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const auth = (op, input, authorization = admin) => send('/api/console/auth-' + op, { authorization }, input);
  let view;
  async function save(data = {}, expected = 200) {
    const res = await auth('roles', { revision: view?.revision, ...data });
    assert.equal(res.status, expected, JSON.stringify(data.op));
    if (expected === 200) view = (await res.json()).data;
  }
  await save();
  assert.equal(view.apps.length, 2);
  const access = [{ app: 'sample', actions: ['edit'] }];
  await save({ op: 'role', name: '编辑', access: [{ app: 'sample', actions: ['unknown'] }] }, 400);
  await save({ op: 'role', name: '编辑', access });
  const role = view.roles[0];
  await save({ op: 'account', name: 'operator', password: 'test-password', enabled: true, role: role.id });
  assert.doesNotMatch(JSON.stringify(view), /test-password|digest|salt/);
  await save({ op: 'deleteRole', id: role.id }, 409);
  await save({ op: 'role', ...role, revision: 'expired' }, 409);
  const login = () => auth('login', { method: 'member', name: 'operator', value: 'test-password' }, '');
  const res = await login();
  assert.equal(res.status, 200);
  const cookie = res.headers.getSetCookie()[0].split(';')[0];
  const recovery = res.headers.getSetCookie()[2].split(';')[0];
  const authorization = 'Bearer ' + (await res.json()).data.token;
  const session = await auth('session', { runtime: true }, authorization);
  assert.deepEqual(
    (await session.json()).data.runtime.map(a => a.name),
    ['sample']
  );
  for (const op of ['roles', 'delegate', 'password']) assert.equal((await auth(op, {}, authorization)).status, 403);
  for (const path of ['/api/system/state', '/apps/other/', '/apps/other/api/view']) assert.equal((await send(path, { authorization })).status, 403, path);
  for (const path of ['/apps/sample/', '/apps/sample/api/view']) assert.equal((await send(path, { cookie })).status, 200, path);
  assert.equal((await send('/apps/sample/api/secret', { cookie }, {})).status, 403);
  assert.equal((await send('/apps/sample/api/write', { cookie }, {})).status, 200);
  // Revoke the role after initial authorization, before the final write.
  beforeWrite = () => save({ op: 'role', ...role, access: [{ app: 'sample', actions: [] }] });
  assert.equal((await send('/apps/sample/api/write', { cookie }, {})).status, 401);
  beforeWrite = undefined;
  assert.equal((await send('/apps/sample/api/write', { cookie }, {})).status, 401);
  assert.equal((await send('/api/console/auth-restore', { cookie: recovery, origin: url, 'X-Console-Revision': '' }, {})).status, 401);
  const next = 'Bearer ' + (await (await login()).json()).data.token;
  assert.equal((await send('/apps/sample/api/write', { authorization: next }, {})).status, 403);
  await save({ op: 'account', ...view.accounts[0], enabled: false });
  assert.equal((await auth('session', {}, next)).status, 401);
  assert.equal((await login()).status, 401);
  await save({ op: 'deleteAccount', id: view.accounts[0].id });
  await save({ op: 'deleteRole', id: role.id });
  const delegation = await auth('delegate', { app: 'sample', actions: ['edit'] });
  assert.equal(delegation.status, 200);
  const delegated = 'Bearer ' + (await delegation.json()).data.token;
  assert.equal((await auth('session', {}, delegated)).status, 403);
  assert.equal((await send('/apps/sample/api/write', { authorization: delegated }, {})).status, 200);
  assert.equal((await auth('logout', {})).status, 200);
  assert.equal((await send('/apps/sample/api/write', { authorization: delegated }, {})).status, 401);
});

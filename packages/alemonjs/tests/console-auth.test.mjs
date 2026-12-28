import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Koa from 'koa';

test('console pairing, permanent password, recovery, revocation and removal of legacy token login', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'alemon-access-'));
  const file = (process.env.CFG_PATH = join(dir, 'test.yaml'));
  delete process.env.ALEMONJS_CONSOLE_TOKEN;
  writeFileSync(file, 'apps: []\n');
  const { getConfig, shutdownLogger } = await import('alemonjs');
  const { default: router } = await import('../lib/application/runtime/http/routers/router.js');
  const server = new Koa().use(router.routes()).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.close();
    getConfig().dispose();
    rmSync(dir, { recursive: true, force: true });
    await shutdownLogger();
  });
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  async function request(action, body, token = '', status = 200) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/console/' + action, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    assert.equal(response.status, status, action);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()).data;
  }
  async function pair() {
    let output = '';
    const capture = t.mock.method(process.stderr, 'write', text => {
      output += text;
      return true;
    });
    try {
      const result = await request('auth-code', {});
      assert.deepEqual(Object.keys(result), ['id']);
      assert.ok(output.includes(result.id.slice(0, 6)));
      const value = output.match(/管理验证码：(\d{8})/)[1];
      return { method: 'code', id: result.id, value };
    } finally {
      capture.mock.restore();
    }
  }
  assert.deepEqual(await request('auth-options', {}), { hasPassword: false });
  const runtime = async (path, token) =>
    fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, { headers: token ? { Authorization: 'Bearer ' + token } : {} });
  for (const path of ['online', 'runtime/apps', 'runtime/apps/unknown']) assert.equal((await runtime(path)).status, 401);
  const expired = await pair();
  await request('auth-code', {}, '', 429);
  now += 300000;
  await request('auth-login', expired, '', 401);
  const exhausted = await pair();
  for (let attempt = 0; attempt < 5; attempt++) {
    await request('auth-login', { ...exhausted, value: 'invalid' }, '', 401);
  }
  await request('auth-login', exhausted, '', 401);
  now += 30000;
  const code = await pair();
  const first = await request('auth-login', code);
  await request('auth-login', code, '', 401);
  await request('state', undefined, first.token);
  assert.equal(first.remainingMs, 1800000);
  const combined = await request('auth-session', { runtime: true }, first.token);
  assert.deepEqual(combined.runtime, (await (await runtime('runtime/apps', first.token)).json()).data);
  assert.equal(combined.remainingMs, 1800000);
  await request('auth-session', { runtime: true }, 'invalid', 401);
  now += 30000;
  assert.deepEqual(await request('auth-session', {}, first.token), { remainingMs: 1770000 });
  now += 1770000;
  await request('auth-session', {}, first.token, 401);
  await request('state', undefined, first.token, 401);
  const temp = await request('auth-login', await pair());
  const password = 'Abc12345';
  await request('auth-password', { password: password.slice(0, 7) }, temp.token, 400);
  await request('auth-password', { password }, temp.token);
  await request('state', undefined, temp.token, 401);
  assert.deepEqual(await request('auth-options', {}), { hasPassword: true });
  const record = file + '.console/password.json';
  assert.ok(!readFileSync(record, 'utf8').includes(password));
  if (process.platform !== 'win32') assert.equal(statSync(record).mode & 0o777, 0o600);
  assert.equal(readFileSync(file, 'utf8'), 'apps: []\n');
  const login = { method: 'password', value: password };
  const old = await request('auth-login', login);
  await request('auth-password', { password: 'fixture-password-second', value: 'wrong' }, old.token, 401);
  const reset = await request('auth-login', await pair());
  const next = 'aB19'.repeat(8);
  await request('auth-password', { password: next }, reset.token);
  await request('state', undefined, old.token, 401);
  await request('auth-session', {}, old.token, 401);
  await request('auth-session', {}, reset.token, 401);
  await request('auth-login', login, '', 401);
  const active = await request('auth-login', { method: 'password', value: next });
  await request('state', undefined, active.token);
  assert.equal((await runtime('runtime/apps', active.token)).status, 200);
  assert.equal((await runtime('online', active.token)).status, 200);
  assert.equal(active.remainingMs, 43200000);
  const other = await request('auth-login', { method: 'password', value: next });
  await request('auth-logout', {}, active.token);
  await request('auth-session', {}, active.token, 401);
  await request('auth-session', {}, other.token);
  const pending = await pair();
  await request('auth-password', { value: next, password: next + 'x' }, other.token, 400);
  await request('auth-password', { value: next, password }, other.token);
  await request('auth-login', pending, '', 401);
  await request('auth-session', {}, other.token, 401);
  const updated = await request('auth-login', login);
  now += 43200000;
  await request('auth-session', {}, updated.token, 401);
  await request('state', undefined, active.token, 401);
  const token = (process.env.ALEMONJS_CONSOLE_TOKEN = 'legacy-fixture-token');
  await request('state', undefined, token, 401);
  await request('auth-login', { method: 'token', value: token }, '', 400);
  delete process.env.ALEMONJS_CONSOLE_TOKEN;
});

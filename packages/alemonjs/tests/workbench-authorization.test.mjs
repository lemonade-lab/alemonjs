import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'alx-auth-'));
process.env.CFG_PATH = join(dir, 'test.yaml');
writeFileSync(process.env.CFG_PATH, 'apps: []\n');
const { shutdownLogger } = await import('alemonjs');
const { grantWorkbenchLogin, authenticate, restoreSession, appsSession } = await import('../lib/application/runtime/console/auth.js');
test.after(async () => {
  await shutdownLogger();
  rmSync(dir, { recursive: true, force: true });
});

test('workbench tickets are scoped, single-use, short-lived and cannot reset passwords', async t => {
  const scope = 'a'.repeat(64);
  const login = (ticket, current = scope, browser = true) => authenticate('auth-login', '', { method: 'workbench' }, { scope: current, ticket, browser });
  const options = context => authenticate('auth-options', '', { workbench: true, autoLogin: true }, context);
  assert.equal((await options({})).workbench, undefined);
  assert.equal((await options({ workbench: true })).autoLogin, undefined);
  assert.equal((await options({ workbench: true, autoLogin: true })).autoLogin, true);
  await assert.rejects(login('forged'), /授权/);
  await assert.rejects(login(undefined), /授权/);
  await assert.rejects(login(grantWorkbenchLogin(scope), 'b'.repeat(64)), /授权/);
  await assert.rejects(login(grantWorkbenchLogin(scope), scope, false), /授权/);
  const expired = grantWorkbenchLogin(scope);
  const now = Date.now();
  const clock = t.mock.method(Date, 'now', () => now + 11000);
  await assert.rejects(login(expired), /授权/);
  clock.mock.restore();
  const ticket = grantWorkbenchLogin(scope);
  const session = await login(ticket);
  assert.equal(session.method, 'workbench');
  assert.ok(session.remainingMs <= 1800000);
  await assert.rejects(login(ticket), /授权/);
  const header = 'Bearer ' + session.token;
  const { resume } = appsSession(header);
  const existing = { workbench: true, autoLogin: true, browser: true, secret: resume, scope };
  assert.equal((await options(existing)).autoLogin, undefined);
  const late = grantWorkbenchLogin(scope);
  await assert.rejects(authenticate('auth-login', '', { method: 'workbench' }, { ...existing, ticket: late }), /已有登录身份/);
  await assert.rejects(login(late), /授权/);
  assert.equal(restoreSession(resume, scope).token, session.token);
  assert.throws(() => restoreSession(resume, 'b'.repeat(64)));
  await assert.rejects(authenticate('auth-password', header, { password: 'ignored-value' }), /原有登录/);
  await authenticate('auth-logout', header, {});
  assert.throws(() => restoreSession(resume, scope));
});

test('workbench hints cannot authorize a browser, and logout requires a manual login', async t => {
  const { default: Koa } = await import('koa');
  const { once } = await import('node:events');
  const { default: router } = await import('../lib/application/runtime/http/routers/router.js');
  const server = new Koa().use(router.routes()).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const scope = 'c'.repeat(64);
  const headers = {
    Origin: origin,
    'Sec-Fetch-Site': 'same-origin',
    'Content-Type': 'application/json',
    'X-Console-Revision': '',
    'X-ALX-Session-Scope': scope,
    'X-ALX-Workbench': '1',
    'X-ALX-Workbench-Auto': '1'
  };
  const post = (action, extra = {}) => fetch(origin + '/api/console/auth-' + action, {
    method: 'POST',
    headers: { ...headers, ...extra },
    body: JSON.stringify({ method: 'workbench' })
  });
  const options = async cookie => (await (await post('options', { cookie })).json()).data;
  assert.equal((await options('')).autoLogin, true);
  const forged = await post('login', { 'X-ALX-Ticket': 'fake' });
  assert.equal(forged.status, 403);
  assert.deepEqual(forged.headers.getSetCookie(), []);
  const login = await post('login', { 'X-ALX-Ticket': grantWorkbenchLogin(scope) });
  assert.equal(login.status, 200);
  const { token } = (await login.json()).data;
  const cookie = login.headers.getSetCookie().find(c => c.startsWith('alemon_resume_')).split(';')[0];
  assert.equal((await options(cookie)).autoLogin, undefined);
  const logout = await post('logout', { cookie, Authorization: 'Bearer ' + token });
  assert.equal(logout.status, 200);
  const marker = logout.headers.getSetCookie().find(c => c.includes('_manual=1'));
  assert.match(marker, /HttpOnly; SameSite=Strict/);
  const after = await options(marker.split(';')[0]);
  assert.equal(after.workbench, true);
  assert.equal(after.autoLogin, undefined);
  assert.equal((await post('restore', { cookie })).status, 401);
});

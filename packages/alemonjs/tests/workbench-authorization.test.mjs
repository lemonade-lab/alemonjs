import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('workbench tickets are scoped, single-use, short-lived and cannot reset passwords', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'alx-auth-'));
  process.env.CFG_PATH = join(dir, 'test.yaml');
  writeFileSync(process.env.CFG_PATH, 'apps: []\n');
  const { shutdownLogger } = await import('alemonjs');
  const { grantWorkbenchLogin, authenticate, restoreSession, appsSession } = await import('../lib/application/runtime/console/auth.js');
  t.after(async () => {
    await shutdownLogger();
    rmSync(dir, { recursive: true, force: true });
  });
  const scope = 'a'.repeat(64);
  const login = (ticket, current = scope, browser = true) => authenticate('auth-login', '', { method: 'workbench' }, { scope: current, ticket, browser });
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
  assert.equal(restoreSession(resume, scope).token, session.token);
  assert.throws(() => restoreSession(resume, 'b'.repeat(64)));
  await assert.rejects(authenticate('auth-password', header, { password: 'ignored-value' }), /原有登录/);
  await authenticate('auth-logout', header, {});
  assert.throws(() => restoreSession(resume, scope));
});

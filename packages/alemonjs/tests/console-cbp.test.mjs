import { getConfig, shutdownLogger } from 'alemonjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import Koa from 'koa';
import router from '../lib/core/cbp/routers/router.js';
import { bindConsoleOwner } from '../lib/core/process/console-access.js';

test('CBP HTTP checks live panel sessions over IPC and fails closed on disconnect', { timeout: 10000 }, async t => {
  t.after(() => {
    getConfig().dispose();
    return shutdownLogger();
  });
  const server = new Koa().use(router.routes()).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const status = async (path, token = '') => {
    const response = await globalThis.fetch('http://127.0.0.1:' + server.address().port + path, {
      headers: token ? { Authorization: 'Bearer ' + token } : {}
    });
    await response.text();
    return response.status;
  };
  assert.equal(await status('/'), 200);
  assert.equal(await status('/api/online'), 401);
  assert.equal(await status('/unregistered'), 401);
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { consoleSession } from './tests/console-session.mjs';
    import { answerConsoleCheck, authenticate } from './lib/application/runtime/console/auth.js';
    const token = await consoleSession();
    process.on('message', answerConsoleCheck);
    process.on('message', async msg => {
      if (msg === 'logout') {
        await authenticate('auth-logout', 'Bearer ' + token, {});
        process.send('logged-out');
      }
    });
    process.send(token);
  `
    ],
    { cwd: new URL('../', import.meta.url), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }
  );
  t.after(() => {
    if (child.exitCode === null && !child.killed) child.kill();
  });
  bindConsoleOwner(child);
  const [token] = await once(child, 'message');
  assert.equal(await status('/api/online', 'x'.repeat(43)), 401);
  assert.equal(await status('/api/online', token), 200);
  assert.equal(await status('/unregistered', token), 404);
  child.send('logout');
  await once(child, 'message');
  assert.equal(await status('/api/online', token), 401);
  child.kill();
  await once(child, 'exit');
  assert.equal(await status('/api/online', token), 401);
});

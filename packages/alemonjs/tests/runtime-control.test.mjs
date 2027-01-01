import process from 'node:process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

test('runtime control serializes opens, switches safely and cleans up', { skip: process.platform === 'win32', timeout: 15000 }, async t => {
  const home = mkdtempSync('/tmp/alx-');
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const previousCwd = process.cwd();
  process.chdir(realpathSync.native(home));
  t.after(() => process.chdir(previousCwd));
  const env = { HOME: home, serverPort: '', LOG_FILE: 'false' };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => (previous === undefined ? Reflect.deleteProperty(process.env, key) : (process.env[key] = previous)));
    process.env[key] = value;
  }
  const configPath = join(home, 'alemon.config.yaml');
  writeFileSync(configPath, 'apps: []\n');
  const { getConfig } = await import('../lib/common/config.js');
  t.after(() => getConfig().dispose());
  const { startRuntimeControl } = await import('../lib/application/runtime/runtime-control.js');
  const dispose = startRuntimeControl();
  t.after(dispose);
  await delay(10);
  const key = createHash('sha256').update(process.cwd()).digest('hex').slice(0, 20);
  const dir = join(home, '.alemonjs', 'run', key);
  const file = join(dir, readdirSync(dir)[0]);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const call = async (action, port = 0) => {
    const socket = connect(file);
    socket.write(JSON.stringify({ action, port }) + '\n');
    let data = '';
    for await (const chunk of socket) data += chunk;
    return JSON.parse(data);
  };
  const status = await call('server.status');
  assert.equal(status.running, false);
  assert.equal(status.protocol, 1);
  assert.ok(status.capabilities.includes('server.start'));
  assert.equal(status.parent, process.ppid);
  assert.ok(status.capabilities.includes('workbench.inspect'));
  const inspected = await call('workbench.inspect');
  assert.equal(inspected.instance, status.instance);
  assert.deepEqual(inspected.inspection.plugins, []);
  assert.deepEqual(Object.keys(inspected.inspection).sort(), ['configState', 'plugins', 'restartKeys']);
  assert.equal(inspected.inspection.configState, 'read');
  const { registerRuntimeApp } = await import('../lib/application/runtime/store.js');
  registerRuntimeApp({ name: 'example', kind: 'plugin', enabled: true, status: 'failed', error: 'private-error', rootDir: home });
  writeFileSync(configPath, 'input: false\nsecret: private-setting\n');
  getConfig().reload();
  const changed = await call('workbench.inspect');
  assert.deepEqual(changed.inspection, {
    configState: 'read',
    restartKeys: ['input'],
    plugins: [{ name: 'example', enabled: true, status: 'failed' }]
  });
  writeFileSync(configPath, 'apps: []\n');
  getConfig().reload();
  assert.deepEqual((await call('workbench.inspect')).inspection.restartKeys, []);
  const health = await call('workbench.health');
  assert.equal(health.instance, status.instance);
  assert.deepEqual(health.health.accounts, []);
  const { observeConnection } = await import('../lib/application/runtime/console/connections.js');
  const { recordReply } = await import('../lib/application/runtime/console/account-health.js');
  const event = { Platform: 'example', BotId: '42', name: 'private.message.create', MessageText: 'never-export-this' };
  observeConnection({ ...event, name: 'connection.ready' });
  observeConnection(event);
  recordReply({ ...event, _sendSucceeded: true });
  assert.ok(!(await call('workbench.health')).health.accounts[0].sent);
  event._sendSucceeded = true;
  recordReply(event);
  const report = await call('workbench.health');
  assert.equal(report.health.accounts[0].state, 'ready');
  assert.ok(report.health.accounts[0].sent >= report.health.accounts[0].received);
  assert.ok(!JSON.stringify(report).includes(event.MessageText));
  const results = await Promise.all(Array.from({ length: 12 }, () => call('server.start')));
  const { port } = results[0];
  assert.ok(port > 0 && results.every(item => item.port === port && item.pid === process.pid));
  const busy = createServer().listen(0, '127.0.0.1');
  t.after(() => busy.close());
  await once(busy, 'listening');
  assert.equal((await call('server.change', busy.address().port)).success, false);
  assert.equal((await call('server.change', -1)).success, false);
  assert.equal((await call('server.status')).port, port);
  const next = await call('server.change');
  assert.ok(next.success && next.port !== port);
  assert.equal((await call('server.stop')).running, false);
  assert.equal((await call('server.start', port)).port, port);
  dispose();
  assert.deepEqual(readdirSync(dir), []);
});

import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, statSync, mkdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import Koa from 'koa';
const dir = mkdtempSync(join(tmpdir(), 'alemon-ops-'));
const file = (process.env.CFG_PATH = join(dir, 'alemon.config.yaml'));
const name = 'ops-git-' + process.pid;
process.env.npm_config_offline = 'true';
writeFileSync(
  file,
  'language: zh-CN\napps:\n  alpha: true\n  beta: true\n  ' + name + ': true\nprocessor:\n  repeated_user_time: 0\n  access:\n    deny: [{platform: blocked}]\n'
);
const fragment = join(dir, 'alemon.config.alpha.yaml');
writeFileSync(fragment, 'alpha: { password: private-value, limit: 7 }\n');
const { consoleSession } = await import('./console-session.mjs');
const token = await consoleSession();
const { getConfig, shutdownLogger, ChildrenApp, Router, onProcessor, loadAppPackage, unloadAppPackage } = await import('alemonjs');
const { createTestEvents } = await import('alemonjs/testing');
const { default: router } = await import('../lib/application/runtime/http/routers/router.js');
const server = new Koa().use(router.routes()).listen(0, '127.0.0.1');
await once(server, 'listening');
after(async () => {
  server.close();
  getConfig().dispose();
  await shutdownLogger();
  rmSync(dir, { recursive: true, force: true });
});
let revision = '';
async function api(path, body, status = 200, key = token) {
  const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/system/' + path, {
    method: body ? 'POST' : 'GET',
    body: JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + key, 'X-Console-Revision': revision }
  });
  const response = await res.json();
  assert.equal(res.status, status, response.message);
  if (response.data?.revision) revision = response.data.revision;
  return response.data;
}
const read = (page, args = {}) => api('ops-read', { page, ...args });
const write = async (op, args = {}, status = 200) => (await api('ops-write', { op, ...args }, status))?.result;
await api('state');
const permission = {
  enabled: true,
  scope: 'all',
  master: false,
  mention: false,
  users: [],
  deniedUsers: [],
  platforms: [],
  bots: [],
  channels: [],
  deniedChannels: []
};
const events = createTestEvents();
let index = 0;
async function send(text, userId = 'player', platform = 'test') {
  const botId = 'bot',
    event = events.groupMessage({ text, userId, botId, platform, messageId: 'm' + ++index });
  onProcessor('message.create', event);
  await delay(35);
}
test('admin and stale revision gates', async () => {
  await api('ops-read', { page: 'tasks' }, 401, 'bad');
  await api('ops-write', { op: 'backup' }, 401, 'bad');
  const old = revision;
  await write('backup-hour', { hour: 5 });
  revision = old;
  await write('backup-hour', { hour: 6 }, 409);
  await api('state');
  assert.equal((await read('backups')).hour, 5);
});
test('Git preview, dirty protection, dependency install, history, lock, validation and branch switch', async t => {
  const local = join(dir, 'checkout'),
    origin = join(dir, 'origin');
  mkdirSync(local);
  mkdirSync(origin);
  const git = (repo, ...args) =>
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo,
      encoding: 'utf8',
      stdio: 'pipe'
    }).trim();
  git(origin, 'init', '-q', '-b', 'main');
  const release = (n, broken = false) => {
    const version = '1.0.' + n;
    mkdirSync(join(origin, 'dep'), { recursive: true });
    writeFileSync(join(origin, 'dep/package.json'), JSON.stringify({ name: 'local-dep', version, type: 'module', main: 'index.js' }));
    writeFileSync(join(origin, 'dep/index.js'), 'export default ' + n);
    writeFileSync(
      join(origin, 'package.json'),
      JSON.stringify({
        name,
        version,
        alemonUpgrade: { mode: n >= 6 ? 'migrate' : 'code' },
        type: 'module',
        main: 'index.js',
        dependencies: n ? { 'local-dep': 'file:dep' } : {}
      })
    );
    writeFileSync(
      join(origin, 'index.js'),
      broken
        ? 'throw Error("failed test activation")'
        : (n ? "import v from 'local-dep';" : 'const v=0;') + "export default {_name:'app',callback:{register(){globalThis.opsVersion=v;return {}}}};"
    );
    git(origin, 'add', '.');
    git(origin, 'commit', '-qm', version);
    return git(origin, 'rev-parse', 'HEAD');
  };
  const initial = release(0);
  git(local, 'init', '-q', '-b', 'main');
  git(local, 'remote', 'add', 'origin', origin);
  git(local, 'fetch', 'origin');
  git(local, 'checkout', '-B', 'main', 'origin/main');
  const path = fileURLToPath(new URL('../node_modules/' + name, import.meta.url));
  symlinkSync(local, path, 'dir');
  t.after(async () => {
    await unloadAppPackage(name);
    rmSync(path);
    delete globalThis.opsVersion;
  });
  await loadAppPackage(name);
  const first = release(1);
  const second = release(2);
  const third = release(3);
  const info = await read('inspect', { name });
  assert.equal(info.local, 'main');
  assert.equal(info.versions[0], third);
  assert.equal(info.commits.length, 3);
  const change = async (version, extra = {}) => (await write('batch', { items: [{ name, version, ...extra }] }))[0];
  writeFileSync(join(local, 'notes'), 'unsaved');
  assert.equal((await change(first)).ok, false);
  assert.equal(readFileSync(join(local, 'notes'), 'utf8'), 'unsaved');
  rmSync(join(local, 'notes'));
  for (const [i, v] of [first, second, third].entries()) {
    const result = await change(v);
    assert.ok(result.ok, result.result);
    assert.equal(globalThis.opsVersion, i + 1);
  }
  assert.equal(git(local, 'rev-parse', 'HEAD'), initial);
  await api('manage', { id: 'git:' + name, operation: 'rollback', version: first }, 400);
  assert.equal(globalThis.opsVersion, 3);
  const { updateBatch } = await import('../lib/application/runtime/console/updates.js');
  const { settings } = await import('../lib/application/runtime/console/settings.js');
  const stale = settings();
  await api('config', { language: 'en-US' });
  const aborted = await updateBatch([{ name, version: first, rollback: true }], false, stale);
  assert.equal(aborted[0].ok, false);
  assert.equal(globalThis.opsVersion, 3);
  await api('config', { language: 'zh-CN' });
  assert.equal((await change(first, { rollback: true })).ok, true);
  assert.equal(globalThis.opsVersion, 1);
  await write('update-rule', { name, hour: -1, branch: 'main', locked: true });
  assert.equal((await change(third)).ok, false);
  await write('update-rule', { name, hour: -1, branch: 'main', locked: false });
  git(origin, 'checkout', '-b', 'feature');
  const bad = release(4, true);
  assert.equal((await change(bad, { branch: 'feature' })).ok, false);
  assert.equal(globalThis.opsVersion, 1);
  const next = release(5);
  assert.equal((await change(next, { branch: 'feature' })).ok, true);
  assert.equal(globalThis.opsVersion, 5);
  assert.equal((await change(initial, { rollback: true })).ok, true);
  assert.equal(globalThis.opsVersion, 0);
  const { runOperations } = await import('../lib/application/runtime/console/operations.js');
  await write('update-rule', { name, hour: 5, branch: 'main', locked: false });
  const tick = new Date(2030, 1, 1, 5, 0);
  await runOperations(tick);
  assert.equal(globalThis.opsVersion, 3);
  const before = (await read('backups')).items;
  assert.equal(before[0].action, '定时备份');
  await runOperations(tick);
  assert.equal((await read('backups')).items[0].id, before[0].id);
  await api('state');
  await write('update-rule', { name, hour: -1, branch: 'main', locked: false });
  const batch = await write('batch', { items: [{ name: 'missing' }, { name, version: third }] });
  assert.deepEqual(
    batch.map(r => r.ok),
    [false, true]
  );
  // The failing generation's streak must not cause the restored version to be paused.
  const { countHandler, failureStreaks } = await import('../lib/application/runtime/console/metrics.js');
  await write('alerts', {
    rule: {
      offline: 0,
      errors: 5,
      backlog: 0,
      memory: 0,
      disk: 0,
      failures: 0,
      pause: true,
      protectUpdates: true,
      reconnect: false,
      channel: false,
      bot: '',
      destination: '',
      webhook: ''
    }
  });
  assert.equal((await change(second)).ok, true);
  for (let i = 0; i < 5; i++) countHandler(name, 10, true);
  await runOperations(tick);
  assert.equal(globalThis.opsVersion, 3);
  assert.equal(failureStreaks.has(name), false);
  assert.equal((await import('alemonjs')).getRuntimeApp(name).status, 'ready');
  assert.equal((await read('updates')).observations.find(o => o.name === name).state, '已回退');
  await api('state');
  const db = join(dir, 'version.txt');
  writeFileSync(db, 'old');
  writeFileSync(
    join(origin, 'alemon.upgrade.mjs'),
    `
    import {readFileSync,writeFileSync} from 'node:fs';
    const db=${JSON.stringify(db)};
    export const check=()=>true,backup=()=>readFileSync(db,'utf8'),
      migrate=()=>writeFileSync(db,'new'),verify=()=>readFileSync(db,'utf8')==='new',
      rollback=(_,id)=>{writeFileSync(db,id);return true;};`
  );
  const fail = release(6, true);
  assert.equal((await change(fail, { branch: 'feature' })).ok, false);
  assert.equal(readFileSync(db, 'utf8'), 'old');
  assert.equal((await change(fail, { branch: 'feature', confirmMigration: true })).ok, false);
  assert.equal(readFileSync(db, 'utf8'), 'old');
  assert.equal(globalThis.opsVersion, 3);
  const migrated = release(7);
  const result = await change(migrated, { branch: 'feature', confirmMigration: true });
  assert.equal(result.ok, true, result.result);
  assert.equal(readFileSync(db, 'utf8'), 'new');
  assert.equal(globalThis.opsVersion, 7);
  assert.equal((await change(third, { rollback: true })).ok, false);
  assert.equal((await change(third)).ok, false);
  const { monitor } = await import('../lib/application/runtime/console/alerts.js');
  const { getRuntimeApp } = await import('alemonjs');
  await monitor({ pause: true, errors: 2 }, { bots: [], errors: [[name, 2]] });
  assert.equal(getRuntimeApp(name).status, 'disposed');
  assert.equal(getConfig().value.apps[name], true);
});
test('access scope respects platform, account, group, user, private and global rules', async () => {
  const access = { allow: [{ platform: 'test', botId: 'bot', scope: 'channel', channelId: 'room' }, { scope: 'private' }], deny: [{ userId: 'banned' }] };
  await write('scope', { name: 'alpha', access });
  const target = { platform: 'test', botId: 'bot', scope: 'channel', channelId: 'room', userId: 'u' };
  for (const [patch, expected] of [
    [{}, true],
    [{ userId: 'banned' }, false],
    [{ botId: 'other' }, false],
    [{ scope: 'private' }, true],
    [{ platform: 'blocked', scope: 'private' }, false]
  ]) {
    assert.equal((await read('probe', { name: 'alpha', target: { ...target, ...patch } })).allowed, expected);
  }
  await write('scope', { name: 'alpha', access: { allow: [{ platform: 'test', channelId: 'room' }] } });
  assert.equal((await read('probe', { name: 'alpha', target: { ...target, scope: 'private' } })).allowed, false);
  await api('ops-read', { page: 'probe', name: 'alpha', target: {} }, 400);
  const history = (await read('backups')).items;
  await write('scope', { name: 'alpha', access: { allow: [{ channelId: 'room' }] } }, 400);
  const after = (await read('backups')).items;
  await write('scope', { name: 'alpha', access: null });
  assert.deepEqual(after, history);
});
test('conflict candidates, priority, alias, permissions and cooldown affect real dispatch', async t => {
  const observed = [];
  for (const owner of ['alpha', 'beta']) {
    const app = new ChildrenApp(owner),
      routes = Router.create({ events: ['message.create'] });
    routes.use('ping', () => () => {
      observed.push(owner);
    });
    app.register({ responseRouter: routes.define });
    app.on();
    t.after(() => app.un());
  }
  const { commandConflicts } = await import('../lib/application/runtime/workbench-comparison.js');
  const duplicate = () => commandConflicts().conflicts.find(c => c.trigger.endsWith('ping'));
  assert.deepEqual(duplicate().candidates.map(c => c.app).sort(), ['alpha', 'beta']);
  const candidates = (await read('commands', { text: 'ping' })).filter(r => r.matched);
  assert.equal(candidates.length, 2);
  assert.ok(candidates.every(c => c.conflict));
  const id = candidates.find(r => r.app === 'beta').id;
  const rule = { id, priority: 15, alias: 'hello', cooldown: 30000, permission };
  await write('command', rule);
  await send('ping');
  assert.deepEqual(observed, ['beta']);
  assert.equal(duplicate().candidates.find(c => c.app === 'beta').completed, 1);
  assert.ok(duplicate().candidates.every(c => !c.replied));
  await send('hello');
  assert.deepEqual(observed, ['beta']);
  await send('hello', 'visitor');
  assert.deepEqual(observed, ['beta', 'beta']);
  await write('command', { ...rule, permission: { ...permission, enabled: false } });
  await send('ping', 'new');
  assert.deepEqual(observed, ['beta', 'beta']);
  await write('command', { ...rule, priority: -5 });
  await send('ping', 'other');
  assert.equal(observed.at(-1), 'alpha');
  const stats = (await read('commands')).find(r => r.id === id).stats;
  assert.equal(stats.ok, 2);
  assert.ok(stats.denied >= 2);
  assert.equal(stats.success, 100);
  await write('command', { ...rule, cooldown: 1 });
  await delay(5);
  await send('hello', 'visitor');
  assert.equal(observed.length, 4);
});
test('restore a single field and full effective configuration without exposing credentials', async () => {
  const id = await write('backup');
  await api('config', { language: 'en-US', autoPort: true });
  const rows = await read('diff', { id });
  assert.ok(rows.some(r => r.path[0] === 'language'));
  assert.ok(!JSON.stringify(await read('backups')).includes('private-value'));
  await write('restore', { id, path: ['language'] });
  assert.equal(getConfig().value.language, 'zh-CN');
  assert.equal(getConfig().value.autoPort, true);
  await write('restore', { id });
  assert.equal(getConfig().storedValue.autoPort, undefined);
  assert.match(readFileSync(fragment, 'utf8'), /private-value/);
  assert.equal(statSync(file + '.console/config-history.json').mode & 0o777, 0o600);
});

const traffic = {
  maintenance: false,
  app: '',
  platform: '',
  bot: '',
  note: '',
  start: 0,
  end: 0,
  exempt: true,
  sender: 0,
  group: 0,
  concurrent: 0,
  duplicate: 0,
  loop: false,
  queue: 0,
  spacing: 0,
  memory: 0
};
test('maintenance targets only stated accounts, exempts masters and ends on time', async () => {
  const { admission, pluginAdmission, enterHandler, sendQueued, deliveryWindow } = await import('../lib/application/runtime/console/traffic.js');
  const group = events.groupMessage({ text: 'test', botId: 'bot' });
  const rule = { ...traffic, maintenance: true, start: 100, end: 200, bot: 'bot', platform: 'test', loop: true };
  await write('traffic', { rule });
  assert.equal(admission(group, 99), '');
  assert.equal(admission(group, 100), '维护中');
  assert.equal(admission({ ...group, IsMaster: true }, 120), '');
  assert.equal(admission({ ...group, BotId: 'different' }, 120), '');
  assert.equal(admission(group, 200), '');
  assert.equal(admission({ ...group, IsBot: true }, 240), '机器人循环防护');
  await write('traffic', { rule: { ...traffic, maintenance: true, app: 'alpha' } });
  assert.equal(pluginAdmission(group, 'alpha'), '维护中');
  assert.equal(pluginAdmission(group, 'beta'), '');
  await write('traffic', { rule: { ...traffic, sender: 1, duplicate: 1000, concurrent: 1, queue: 1, spacing: 5 } });
  assert.equal(admission(group, 500), '');
  assert.equal(admission(group, 510), '重复消息');
  assert.equal(admission({ ...group, MessageText: 'other' }, 520), '请求过于频繁');
  const release = enterHandler('alpha');
  assert.equal(pluginAdmission(group, 'alpha'), '插件并发已满');
  release();
  assert.equal(pluginAdmission(group, 'alpha'), '');
  const first = sendQueued(
    () => delay(15, 'ok'),
    () => false
  );
  assert.equal(deliveryWindow().pending, 1);
  assert.equal(
    await sendQueued(
      async () => true,
      () => false
    ),
    false
  );
  assert.equal(await first, 'ok');
  assert.equal(deliveryWindow().pending, 0);
  const failed = sendQueued(async () => { throw Error('queued failure'); }, () => false);
  assert.equal(deliveryWindow().pending, 1);
  await assert.rejects(failed, /queued failure/);
  assert.equal(deliveryWindow().pending, 0);
  assert.equal(await sendQueued(async () => 'recovered', () => false), 'recovered');
  await write('traffic', { rule: { ...traffic, memory: 1 } });
  assert.equal(admission(group), '高负载保护');
  await write('traffic', { rule: traffic });
});
test('local webhook, deduplication, incident recovery, offline threshold and failure history', async t => {
  const { monitor, alertHistory } = await import('../lib/application/runtime/console/alerts.js');
  const received = [];
  const sink = createServer((req, res) => {
    received.push(req.url);
    res.statusCode = req.url.includes('fail') ? 500 : 200;
    res.end();
  }).listen(0, '127.0.0.1');
  await once(sink, 'listening');
  t.after(() => sink.close());
  const rule = {
    offline: 1,
    errors: 2,
    memory: 100,
    disk: 100,
    failures: 50,
    backlog: 10,
    reconnect: false,
    pause: false,
    channel: false,
    bot: '',
    destination: '',
    webhook: 'http://127.0.0.1:' + sink.address().port + '/private-value'
  };
  await write('alerts', { rule });
  assert.ok(!JSON.stringify(await read('alerts')).includes('private-value'));
  const sample = {
    memory: 110,
    disk: 15,
    pending: 10,
    total: 10,
    failed: 8,
    errors: [['alpha', 3]],
    bots: [{ key: 'qq', state: 'offline', Platform: 'qq', BotId: 'a' }]
  };
  await monitor(rule, sample, 1000);
  assert.equal(received.length, 5);
  await monitor(rule, sample, 2500);
  assert.equal(received.length, 6);
  await monitor(rule, sample, 3000);
  assert.equal(received.length, 6);
  await monitor(rule, { ...sample, memory: 1 }, 4000);
  await monitor({ ...rule, webhook: rule.webhook + 'fail' }, sample, 5000);
  assert.equal(received.length, 7);
  assert.equal(alertHistory()[0].result, 'Webhook 拒绝');
  await write('alerts', { rule: { ...rule, webhook: '', clear: true } });
});
test('task panel pauses, resumes, prevents overlap, records overtime and errors, cleans on unload', async () => {
  const { scheduleInterval, scheduleTimeout, scheduleCron, scheduleCancelByApp } = await import('../lib/application/runtime/schedule-store.js');
  const owner = 'task-fixture';
  let calls = 0;
  let release;
  const pending = new Promise(resolve => {
    release = resolve;
  });
  const id = scheduleInterval(
    async () => {
      calls++;
      await pending;
    },
    60000,
    owner
  );
  const timer = scheduleTimeout(
    () => {
      calls++;
    },
    60000,
    owner
  );
  const cron = scheduleCron(
    '0 0 1 1 *',
    () => {
      throw Error('fixture');
    },
    owner
  );
  try {
    const control = (id, mode, ms, status) => write('task', { id, mode, ms }, status);
    await control(id, 'pause');
    await control(id, 'timeout', 5);
    await control(id, 'run');
    await control(id, 'run', undefined, 409);
    await delay(10);
    const task = async id => (await read('tasks')).tasks.find(r => r.id === id);
    assert.equal((await task(id)).history[0].outcome, '超时，等待结束');
    release();
    await delay(1);
    assert.equal((await task(id)).history[0].outcome, '超时后成功');
    await control(id, 'resume');
    assert.ok((await task(id)).next);
    await control(timer, 'pause');
    await control(timer, 'resume');
    await control(timer, 'run');
    assert.equal(calls, 2);
    assert.equal(await task(timer), undefined);
    assert.ok((await read('tasks')).completed.some(r => r.id === timer));
    const slow = scheduleTimeout(
      () => {
        const until = performance.now() + 12;
        while (performance.now() < until) {
          /* 同步任务阻塞计时器 */
        }
      },
      60000,
      owner
    );
    await control(slow, 'timeout', 2);
    await control(slow, 'run');
    assert.equal((await read('tasks')).completed.find(r => r.id === slow).history[0].outcome, '超时后成功');
    await control(cron, 'run');
    assert.equal((await task(cron)).history[0].outcome, '失败');
    assert.ok((await task(cron)).next);
  } finally {
    release();
    scheduleCancelByApp(owner);
  }
  assert.ok(!(await read('tasks')).tasks.some(r => r.appName === owner));
});

test('offline alert reconnects the specified instance and routes private and group notifications', async t => {
  const { monitor } = await import('../lib/application/runtime/console/alerts.js');
  const { setDirectSend } = await import('../lib/application/runtime/cbp/processor/transport.js');
  const { actionRequestResolves, actionRequestTimeouts } = await import('../lib/application/runtime/cbp/processor/request-registry.js');
  const actions = [];
  setDirectSend(({ id, payload }) => {
    actions.push(payload);
    const data =
      payload.action === 'connection.status'
        ? { Platform: 'test', bots: [{ BotId: 'dropped', state: 'offline', reconnectInstance: 'only-a' }] }
        : payload.input;
    queueMicrotask(() => {
      clearTimeout(actionRequestTimeouts.get(id));
      actionRequestTimeouts.delete(id);
      actionRequestResolves.get(id)([{ code: 2000, data }]);
      actionRequestResolves.delete(id);
    });
    return true;
  });
  t.after(() => setDirectSend(null));
  const sample = { errors: [], bots: [{ state: 'offline', Platform: 'test', BotId: 'dropped', key: 'a', canReconnect: true }] };
  const rule = { offline: 3, reconnect: true, bot: 'notifier', destination: 'admin', channel: false };
  await monitor(rule, sample, 1000);
  assert.equal(actions.length, 0);
  await monitor(rule, sample, 5000);
  assert.deepEqual(
    actions.map(a => a.action),
    ['connection.status', 'connection.reconnect', 'message.send.user']
  );
  assert.equal(actions[1].input.instance, 'only-a');
  assert.equal(actions[2].input.UserId, 'admin');
  await monitor({ ...rule, channel: true, memory: 100 }, { bots: [], errors: [], memory: 102 }, 6000);
  assert.equal(actions.at(-1).input.ChannelId, 'admin');
});

test('a rejected group message does not spend the sender quota in another group', async () => {
  const { admission } = await import('../lib/application/runtime/console/traffic.js');
  await write('traffic', { rule: { ...traffic, sender: 1, group: 1 } });
  const msg = { Platform: 'test', BotId: 'bot', ChannelId: 'room', UserId: 'one' };
  assert.equal(admission(msg, 1), '');
  assert.equal(admission({ ...msg, UserId: 'two' }, 2), '请求过于频繁');
  assert.equal(admission({ ...msg, UserId: 'two', ChannelId: 'other' }, 3), '');
});
test('a missing account interrupts continuous offline time', async () => {
  const { monitor, alertHistory } = await import('../lib/application/runtime/console/alerts.js');
  const sample = { errors: [], bots: [{ key: 'gap', state: 'offline', Platform: 'qq', BotId: 'gap' }] };
  const rule = { offline: 5 };
  await monitor(rule, sample, 1000);
  await monitor(rule, { ...sample, bots: [] }, 2000);
  await monitor(rule, sample, 8000);
  assert.equal(
    alertHistory().some(x => x.key === 'offline/gap'),
    false
  );
  await monitor(rule, sample, 13000);
  assert.equal(
    alertHistory().some(x => x.key === 'offline/gap'),
    true
  );
});

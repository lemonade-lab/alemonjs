import { consoleSession } from './console-session.mjs';
import assert from 'node:assert/strict';
import { test, after } from 'node:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import Koa from 'koa';
import YAML from 'yaml';

const dir = mkdtempSync(join(tmpdir(), 'alemon-console-'));
const file = (process.env.CFG_PATH = join(dir, 'legacy.yaml'));
const token = await consoleSession();
writeFileSync(file, '# keep\nlegacy: { nested: private-value }\napps: [one, two]\nprocessor:\n  repeated_user_time: 0\n');
const { getConfig, shutdownLogger, ChildrenApp, Router, onProcessor } = await import('alemonjs');
const { default: router } = await import('../lib/application/runtime/http/routers/router.js');
const { setDirectSend } = await import('../lib/application/runtime/cbp/processor/transport.js');
const { actionRequestResolves, actionRequestTimeouts } = await import('../lib/application/runtime/cbp/processor/request-registry.js');
const server = new Koa().use(router.routes()).listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port + '/';
after(async () => {
  setDirectSend(null);
  server.close();
  getConfig().dispose();
  rmSync(dir, { recursive: true, force: true });
  await shutdownLogger();
});
const raw = () => readFileSync(file, 'utf8');
let version = '';
async function request(action = 'state', input, expected = 200, auth = token) {
  const res = await fetch(base + 'api/console/' + action, {
    method: input === undefined ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + auth, 'X-Console-Revision': version },
    body: Buffer.isBuffer(input) ? input : JSON.stringify(input)
  });
  const body = await res.json();
  assert.equal(res.status, expected, body.message);
  if (body.data?.revision) version = body.data.revision;
  return body.data;
}
test('authorization, schema whitelist, external edits and comment preservation', async () => {
  await request('state', undefined, 401, 'fake');
  await request('state', undefined, 401, '');
  const initial = await request();
  assert(!JSON.stringify(initial).includes('private-value'));
  await request('config', { language: 'invalid' }, 400);
  await request('config', { 'legacy.nested': 'no' }, 400);
  writeFileSync(file, raw() + '# outside\n');
  await request('config', { language: 'en-US' }, 409);
  await request();
  await request('config', { language: 'en-US', 'disabled_selects.private.message.create': false });
  assert.equal(getConfig().value.language, 'en-US');
  assert.equal(getConfig().value.disabled_selects['private.message.create'], false);
  assert.match(raw(), /# keep/);
  assert.match(raw(), /# outside/);
  assert.equal(YAML.parse(raw()).legacy.nested, 'private-value');
});
test('legacy list and boolean entries upgrade without dropping options', async () => {
  await request();
  const options = (name, options) => request('plugin', { name, operation: 'options', options });
  await options('one', { order: 4, prefix: '!' });
  assert.deepEqual(YAML.parse(raw()).apps, { one: { order: 4, enabled: true, command: { prefix: '!' } }, two: true });
  await options('two', { channelMentionOnly: true });
  await options('one', { order: 1 });
  assert.equal(getConfig().value.apps.one.command.prefix, '!');
  await request('plugin', { name: 'unknown', operation: 'enable' }, 400);
  await request('plugin', { name: 'two', operation: 'disable' });
  assert.equal(getConfig().value.apps.two.enabled, false);
});
test('installed plugin management, web panel, reload and disable', { skip: !process.getBuiltinModule('node:module').registerHooks }, async t => {
  const name = 'console-plugin-' + process.pid;
  const pkg = fileURLToPath(new URL('../node_modules/' + name + '/', import.meta.url));
  mkdirSync(join(pkg, 'dist'), { recursive: true });
  t.after(() => rmSync(pkg, { recursive: true, force: true }));
  writeFileSync(
    join(pkg, 'package.json'),
    JSON.stringify({
      type: 'module',
      main: 'index.js',
      name,
      alemonjs: {
        config: [
          { name: 'token', type: 'string' },
          { name: 'limit', type: 'number' }
        ]
      }
    })
  );
  writeFileSync(
    join(pkg, 'index.js'),
    "import {defineChildren} from 'alemonjs';export default defineChildren({register(){return {panelTitle:'示例管理',consoleVariables:{hello:{title:'示例',example:'hi',resolve:()=>42}}}}})"
  );
  writeFileSync(join(pkg, 'dist', 'index.html'), 'console fixture');
  const config = YAML.parse(raw());
  config.apps[name] = { enabled: false, extra: 'keep', access: { deny: [{ platform: 'example' }] } };
  writeFileSync(file, YAML.stringify(config));
  getConfig().reload();
  await request();
  const edited = await request('plugin', { name, operation: 'options', options: {}, business: { token: 'secret-test-value', limit: 42 } });
  assert(!JSON.stringify(edited).includes('secret-test-value'));
  assert.equal(YAML.parse(raw())[name].limit, 42);
  await request('plugin', { name, operation: 'options', options: {}, business: { unknown: 42 } }, 400);
  const operate = op => request('plugin', { name, operation: op });
  const app = state => state.runtime.find(a => a.name === name);
  const { variableList } = await import('alemonjs/panel');
  const variable = () => variableList().filter(v => v.key === 'plugin:' + name + ':hello');
  const enabled = await operate('enable');
  assert.equal(app(enabled).status, 'ready');
  assert.equal(app(enabled).capabilities.panelTitle, '示例管理');
  assert.ok(!('variables' in enabled));
  assert.equal(variable().length, 1);
  const page = base + 'apps/' + name + '/';
  assert.equal((await globalThis.fetch(page)).status, 401);
  const session = await globalThis.fetch(base + 'api/console/auth-session', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: '{}'
  });
  assert.deepEqual(session.headers.getSetCookie(), []);
  const { appsSession, appsCookie } = await import('../lib/application/runtime/console/auth.js');
  const cookie = appsCookie(server.address().port) + '=' + appsSession('Bearer ' + token).value;
  assert.match(await (await fetch(page, { headers: { cookie } })).text(), /console fixture/);
  const reloaded = await operate('reload');
  assert.equal(app(reloaded).status, 'ready');
  assert.equal(variable().length, 1);
  const disabled = await operate('disable');
  assert.equal(app(disabled).status, 'disposed');
  assert.equal(variable().length, 0);
  assert.deepEqual(YAML.parse(raw()).apps[name], config.apps[name]);
});

test('console excludes removed debugging endpoints', async () => {
  assert.equal('testPlugins' in (await request()), false);
  await request('simulate', {}, 404);
  await request('traces', {}, 404);
});
test('metrics use a system session', async () => {
  await request('metrics', {}, 401, 'invalid');
  const metrics = await request('metrics', {});
  assert(metrics.samples.at(-1).rss > 0);
  assert.equal(metrics.samples.at(-1).messages, 0);
});

test(
  'market installs a local Git fixture, updates, restores failed activation, rolls back and uninstalls',
  { skip: !process.getBuiltinModule('node:module').registerHooks },
  async t => {
    const { execFileSync } = await import('node:child_process');
    const repo = join(dir, 'fixture');
    mkdirSync(repo);
    const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    const name = 'console-market-fixture';
    const source = 'https://github.com/example/console-market-fixture';
    const id = 'resource-test';
    const item = { id, name, installMode: 'git', repositoryUrl: source, type: 'js-plugin' };
    const original = globalThis.fetch;
    t.mock.method(globalThis, 'fetch', (url, ...args) =>
      String(url).startsWith('https://open.alemonjs.com/')
        ? Response.json({ data: String(url).includes('?') ? [item] : item, total: 1 })
        : original(url, ...args)
    );
    const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'url.file://' + repo + '.insteadOf', GIT_CONFIG_VALUE_0: source };
    for (const [k, v] of Object.entries(env)) {
      const old = process.env[k];
      process.env[k] = v;
      t.after(() => {
        if (old === undefined) delete process.env[k];
        else process.env[k] = old;
      });
    }
    function release(version, valid = true) {
      writeFileSync(join(repo, 'package.json'), JSON.stringify({ name, version, type: 'module', main: 'index.js', peerDependencies: { alemonjs: '>=2' } }));
      const framework = new URL('../lib/index.js', import.meta.url).href;
      writeFileSync(join(repo, 'version.js'), 'export const version = ' + JSON.stringify(version));
      writeFileSync(
        join(repo, 'index.js'),
        valid
          ? `
        import { Router } from ${JSON.stringify(framework)};
        import { version } from './version.js';
        export default {_name:'app',callback:{onHealthCheck(){return version !== '2.1.0'}, register(){
          const router = Router.create({events:['message.create']});
          router.use('market-version', () => () => { globalThis.marketReplies.push(version); });
          return { responseRouter:router.define };
        }}};
      `
          : "throw Error('broken fixture')"
      );
      git('add', '.');
      git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', version);
      return git('rev-parse', 'HEAD');
    }
    const { createTestEvents } = await import('alemonjs/testing');
    const events = createTestEvents();
    let probe = 0;
    globalThis.marketReplies = [];
    t.after(() => Reflect.deleteProperty(globalThis, 'marketReplies'));
    async function verifyReply(expected) {
      globalThis.marketReplies.length = 0;
      onProcessor('message.create', events.groupMessage({ text: 'market-version', userId: 'market-' + ++probe }));
      for (let n = 0; n < 50 && !globalThis.marketReplies.length; n++) await wait(5);
      assert.deepEqual(globalThis.marketReplies, [expected]);
    }
    function verifyRestart(expected) {
      const url = new URL('../lib/index.js', import.meta.url).href;
      const script = `
        import { loadAppPackage, onProcessor, getConfig, shutdownLogger } from ${JSON.stringify(url)};
        import { createTestEvents } from ${JSON.stringify(new URL('../lib/testing/index.js', import.meta.url).href)};
        globalThis.marketReplies=[];
        await loadAppPackage('${name}');
        onProcessor('message.create',createTestEvents().groupMessage({text:'market-version'}));
        for(let n=0;n<50 && !marketReplies.length;n++) await new Promise(resolve=>setTimeout(resolve,5));
        getConfig().dispose();
        await shutdownLogger();
        process.exit(JSON.stringify(marketReplies)===JSON.stringify(['${expected}'])?0:1);
      `;
      execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: dir, timeout: 10000, stdio: 'pipe' });
    }
    const first = release('1.0.0');
    assert.equal((await request('catalog', {}))[0].name, name);
    assert.equal((await request('details', { id })).versions[0], first);
    const perform = (operation, version, status = 200) => request('manage', { id, source, operation, version }, status);
    const current = async () => (await request('package-status', {})).installed[0]?.active.version;
    await request();
    await perform('install', 'invalid', 400);
    await perform('install', first);
    assert.equal(await current(), '1.0.0');
    assert(YAML.parse(raw()).apps[name]);
    await verifyReply('1.0.0');
    const second = release('2.0.0');
    const previousRaw = raw();
    const conflict = perform('update', second, 409);
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await request('package-status', {})).operationId) break;
      await wait(2);
    }
    writeFileSync(file, previousRaw + '\n# external edit\n');
    await conflict;
    assert.equal(await current(), '1.0.0');
    await verifyReply('1.0.0');
    await request();
    const update = perform('update', second);
    for (let attempt = 0; attempt < 100; attempt++) {
      if ((await request('package-status', {})).operationId) break;
      await wait(2);
    }
    await perform('update', second, 409);
    await update;
    assert.equal(await current(), '2.0.0');
    await verifyReply('2.0.0');
    assert.equal((await request('package-status', {})).installed[0].checked, true);
    await perform('update', release('2.1.0'), 500);
    await verifyReply('2.0.0');
    await perform('update', release('3.0.0', false), 500);
    assert.equal(await current(), '2.0.0');
    await verifyReply('2.0.0');
    verifyRestart('2.0.0');
    const restored = await request('package-status', {});
    assert.equal(restored.installed[0].runningVersion, '2.0.0');
    assert.equal(restored.history[0].outcome, '失败，已恢复旧版');
    assert.ok(restored.history[0].operationId);
    const logs = await request('logs', {});
    const failure = logs.items.find(row => row.operationId === restored.history[0].operationId);
    assert.equal(failure.plugin, name);
    assert.equal(failure.level, 'error');
    assert.match(failure.text, /已恢复旧版/);
    assert.equal(new Set(restored.history.map(h => h.operationId)).size, restored.history.length);
    assert.equal((await request()).runtime.find(x => x.name === name).status, 'ready');
    await perform('rollback');
    assert.equal(await current(), '1.0.0');
    await verifyReply('1.0.0');
    verifyRestart('1.0.0');
    const active = (await request('package-status', {})).installed[0].active;
    const entry = join(file + '.console', 'packages', active.dir, 'index.js');
    const originalEntry = readFileSync(entry);
    try {
      writeFileSync(entry, "throw Error('cannot restore')");
      await perform('update', release('4.0.0', false), 500);
      const failed = await request('package-status', {});
      assert.equal(failed.history[0].outcome, '恢复失败，请人工处理');
      assert.equal(failed.installed[0].runningVersion, undefined);
    } finally {
      writeFileSync(entry, originalEntry);
    }
    await request();
    await perform('uninstall');
    assert.equal(await current(), undefined);
    assert.equal(YAML.parse(raw()).apps[name], undefined);
  }
);

test('admin logs bound retention, redact secrets and resume from the client cursor', async () => {
  await request('logs', {}, 401, 'invalid');
  const { recordLog } = await import('../lib/common/recent-logs.js');
  const start = await request('logs', {});
  for (let i = 0; i < 505; i++) recordLog('info', [i]);
  recordLog('error', [{ message: 'authorization: Bearer secret-value', data: 'never-expose' }]);
  const batch = await request('logs', { stream: start.stream, after: start.seq });
  assert.equal(batch.gap, true);
  assert.equal(batch.items.length, 500);
  assert.doesNotMatch(JSON.stringify(batch), /secret-value|never-expose/);
  assert.match(batch.items.at(-1).text, /敏感/);
  recordLog('warn', ['resume']);
  const resumed = await request('logs', { stream: batch.stream, after: batch.seq });
  assert.equal(resumed.gap, false);
  assert.deepEqual(
    resumed.items.map(r => r.text),
    ['resume']
  );
});

test('trace summaries isolate concurrent events and omit bodies', async () => {
  await request('message-traces', {}, 401, 'invalid');
  const { beginTrace, traceStep, endTrace } = await import('../lib/application/runtime/console/traces.js');
  const cases = [
    ['completed', '', {}, '未匹配'],
    ['consumed', '权限拒绝', {}, '权限拒绝'],
    ['error', '进入处理器', {}, '处理异常'],
    ['consumed', '进入处理器', {}, '已处理，未发送'],
    ['consumed', '发送失败回执', { _lastSendError: 'private-body' }, '发送失败'],
    ['consumed', '发送成功回执', { _sendSucceeded: true }, '发送成功']
  ];
  await Promise.all(
    cases.map(async ([reason, step, flags], i) => {
      const event = { Platform: 'test', BotId: String(i), MessageText: 'private-body', ...flags };
      beginTrace(event);
      await wait(6 - i);
      if (step) traceStep(event, step, 'app' + i);
      endTrace(event, reason);
    })
  );
  const rows = await request('message-traces', {});
  assert.doesNotMatch(JSON.stringify(rows), /private-body/);
  cases.forEach(([, step, , result], i) => {
    const row = rows.find(r => r.account === 'test/' + i);
    assert.equal(row.result, result);
    if (step) assert.equal(row.steps[1].plugin, 'app' + i);
  });
});

test('reconnect requires admin, declared capability and explicit account', async () => {
  await request('reconnect', {}, 401, 'invalid');
  const sent = [];
  setDirectSend(({ id, payload }) => {
    const data =
      payload.action === 'connection.status'
        ? {
            Platform: 'test',
            bots: [
              { BotId: 'a', state: 'offline', reconnectInstance: 'test-instance' },
              { BotId: 'b', state: 'ready' }
            ]
          }
        : payload.input;
    if (payload.action === 'connection.reconnect') sent.push(data);
    queueMicrotask(() => {
      clearTimeout(actionRequestTimeouts.get(id));
      actionRequestTimeouts.delete(id);
      actionRequestResolves.get(id)([{ code: 2000, data }]);
      actionRequestResolves.delete(id);
    });
    return true;
  });
  try {
    await request();
    await request('reconnect', { Platform: 'test', BotId: 'b' }, 409);
    await request('reconnect', { Platform: 'test', BotId: 'a' });
    assert.deepEqual(sent, [{ Platform: 'test', BotId: 'a', instance: 'test-instance' }]);
  } finally {
    setDirectSend(null);
  }
});

test('isolated sample execution requires admin and never calls the live transport', async () => {
  await request('offline-test', {}, 401, 'invalid');
  const env = await request('offline-test', { preview: true });
  if (!env.available) {
    await request('offline-test', { text: 'sample', kind: 'group' }, 409);
    return;
  }
  let sends = 0;
  setDirectSend(() => {
    sends++;
    return false;
  });
  const old = process.env.ALEMON_TEST_HANDLER;
  delete process.env.ALEMON_TEST_HANDLER;
  try {
    for (const kind of ['group', 'private', 'mention', 'group']) {
      const result = await request('offline-test', { kind, text: 'sample' });
      assert.deepEqual(result.messages, [kind === 'mention' ? '@ sample' : 'sample']);
      assert.equal(result.event.name, kind === 'private' ? 'private.message.create' : 'message.create');
    }
    const handler = join(dir, 'probe.mjs');
    writeFileSync(
      handler,
      `
      import {readFileSync,writeFileSync} from 'node:fs';
      export default async () => {
        if (process.env.ALEMON_TEST_HANDLER) throw Error('inherited');
        for (const action of [() => readFileSync(${JSON.stringify(file)}), () => writeFileSync(${JSON.stringify(join(dir, 'escape'))},'x')]) {
          try { action(); throw Error('escaped'); } catch (e) { if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e; }
        }
      }
    `
    );
    process.env.ALEMON_TEST_HANDLER = handler;
    assert.deepEqual((await request('offline-test', { kind: 'group', text: 'probe' })).messages, []);
    assert.equal(sends, 0);
  } finally {
    if (old === undefined) delete process.env.ALEMON_TEST_HANDLER;
    else process.env.ALEMON_TEST_HANDLER = old;
    setDirectSend(null);
  }
});

test('actual processor dispatch classifies commands without exposing the message body', async t => {
  const { createTestEvents } = await import('alemonjs/testing');
  const { setPolicy, commandId } = await import('../lib/application/runtime/console/permission.js');
  const { recordEventSendResults } = await import('../lib/application/runtime/hook-event-context.js');
  const name = 'trace-integration';
  const app = new ChildrenApp(name);
  const routes = Router.create({ events: ['message.create'] });
  const results = ['未匹配', '权限拒绝', '处理异常', '已处理，未发送', '发送失败', '发送成功'];
  for (const n of [1, 2, 3, 4, 5]) {
    routes.use('private-probe-' + n, () => event => {
      if (n === 2) throw Error('fixture');
      if (n >= 4) recordEventSendResults([{ code: n === 4 ? 4000 : 2000, message: 'fixture' }], event);
    });
  }
  app.register({ responseRouter: routes.define });
  app.on();
  t.after(() => app.un());
  const policy = {
    enabled: false,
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
  setPolicy(commandId(name, 'dsl', 'private-probe-1'), policy);
  const events = createTestEvents();
  for (let i = 0; i < 6; i++) {
    const event = events.groupMessage({ text: 'private-probe-' + i, botId: 'dispatch-' + i, userId: 'visitor-' + i });
    onProcessor('message.create', event);
  }
  let traces = [];
  for (let i = 0; i < 50; i++) {
    traces = (await request('message-traces', {})).filter(r => r.account.includes('dispatch-')).sort((a, b) => a.account.localeCompare(b.account));
    if (traces.length === 6) break;
    await wait(10);
  }
  assert.doesNotMatch(JSON.stringify(traces), /private-probe/);
  assert.doesNotMatch(JSON.stringify(await request('logs', {})), /private-probe/);
});

test('a paused log reader cannot stall processing or expand the log ring', async () => {
  const { request: open } = await import('node:http');
  const { recordLog } = await import('../lib/common/recent-logs.js');
  const { createTestEvents } = await import('alemonjs/testing');
  for (let i = 0; i < 500; i++) recordLog('info', ['x'.repeat(1000)]);
  const slow = open(base + 'api/system/logs', { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
  const received = once(slow, 'response');
  slow.end('{}');
  const [stream] = await received;
  stream.pause();
  try {
    assert.equal(stream.statusCode, 200);
    onProcessor('message.create', createTestEvents().groupMessage({ botId: 'during-read', userId: 'slow-reader' }));
    for (let n = 0; n < 50; n++) {
      const rows = await request('message-traces', {});
      if (rows.some(r => r.account === 'test/during-read')) break;
      await wait(10);
    }
    assert.ok((await request('message-traces', {})).some(r => r.account === 'test/during-read'));
    assert.equal((await request('logs', {})).items.length, 500);
  } finally {
    stream.destroy();
    slow.destroy();
  }
});

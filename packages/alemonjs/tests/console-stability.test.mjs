import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
const dir = mkdtempSync(join(tmpdir(), 'alemon-stable-'));
process.env.CFG_PATH = join(dir, 'alemon.config.yaml');
writeFileSync(process.env.CFG_PATH, 'apps: {}\nprocessor: {repeated_user_time: 0}\n');
const fw = await import('alemonjs');
const { createTestEvents } = await import('alemonjs/testing');
const { resourceReport } = await import('../lib/application/runtime/resources.js');
const { beginHandover, bufferMessage, handovers } = await import('../lib/application/runtime/handover.js');
after(async () => {
  fw.getConfig().dispose();
  await fw.shutdownLogger();
  rmSync(dir, { recursive: true, force: true });
});
test('100 reloads release recorded handles; buffered commands run exactly once after readiness', async t => {
  const root = mkdtempSync(fileURLToPath(new URL('../node_modules/stable-', import.meta.url)));
  const name = basename(root).toLowerCase() + '-fixture',
    file = join(root, '..', name);
  const { symlinkSync } = await import('node:fs');
  symlinkSync(root, file, 'dir');
  const key = Symbol.for(name);
  let unblock, entered;
  const gate = new Promise(r => (unblock = r)),
    start = new Promise(r => (entered = r));
  const state = (globalThis[key] = { open: 0, messages: [], hold: null });
  t.after(async () => {
    unblock();
    await fw.unloadAppPackage(name);
    Reflect.deleteProperty(globalThis, key);
    rmSync(file);
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name, type: 'module', main: 'index.js' }));
  writeFileSync(
    join(root, 'index.js'),
    `
 import {defineChildren,trackResource, Router} from 'alemonjs';
 const state=globalThis[Symbol.for('${name}')];
 export default defineChildren({
 bufferCommands:['check'],
 onCreated(){state.open++;trackResource(state,s=>{s.open--;},'connection');},
 async onReady(){if(state.hold)await state.hold();},
 register(){const routes=Router.create({events:['message.create']});routes.use('check',()=>e=>{state.messages.push(e.MessageId)});return {responseRouter:routes.define};}
 });`
  );
  await fw.loadAppPackage(name);
  const events = createTestEvents();
  const other = new fw.ChildrenApp('side'),
    router = fw.Router.create({ events: ['message.create'] });
  let side = 0;
  router.use('other', () => () => {
    side++;
  });
  other.register({ responseRouter: router.define });
  other.on();
  t.after(() => other.un());
  for (let i = 1; i <= 100; i++) {
    if (i === 100)
      state.hold = () => {
        entered();
        return gate;
      };
    const task = fw.reloadAppPackage(name);
    if (i === 100) {
      await Promise.race([start, task]);
      const send = (id, text) => fw.onProcessor('message.create', events.groupMessage({ userId: id, messageId: id, text }));
      for (let j = 1; j <= 10; j++) {
        send('m' + j, 'check');
        send('m' + j, 'check');
        send('b' + j, 'other');
      }
      await wait(80);
      assert.equal(side, 10);
      assert.equal(state.messages.length, 0);
      unblock();
    }
    await task;
    assert.equal(state.open, 1);
  }
  for (let i = 0; i < 100 && state.messages.length < 10; i++) await wait(10);
  assert.deepEqual(
    state.messages,
    Array.from({ length: 10 }, (_, i) => 'm' + (i + 1))
  );
  assert.equal(handovers().find(x => x.name === name).rejected, 10);
  await fw.unloadAppPackage(name);
  assert.equal(state.open, 0);
  assert.equal(resourceReport().find(x => x.name === name).released, 101);
});
test('bounded handover drops overflow and never replays on failed readiness', () => {
  const finish = beginHandover('lost', ['ping']);
  let ran = 0;
  for (let i = 1; i <= 32; i++) assert.ok(bufferMessage({ MessageText: 'ping', MessageId: String(i), ChannelId: 'same' }, () => ran++));
  assert.equal(handovers().find(x => x.name === 'lost').pending, 30);
  finish(false);
  assert.equal(ran, 0);
  assert.equal(handovers().find(x => x.name === 'lost').rejected, 32);
});
test('upgrade safety, verified rollback and persistent quarantine', async () => {
  const { planUpgrade } = await import('../lib/application/runtime/console/upgrade.js');
  const { assertCanMount, migrationJournal } = await import('../lib/application/runtime/load-modules/upgrade-guard.js');
  const pkg = join(dir, 'package.json'),
    ctx = { operationId: 'id1', name: 'demo', from: 'a', to: 'b' };
  writeFileSync(pkg, '{}');
  await assert.rejects(planUpgrade(dir, ctx, true, false), /自动更新/);
  writeFileSync(pkg, JSON.stringify({ alemonUpgrade: { mode: 'migrate' } }));
  await assert.rejects(planUpgrade(dir, ctx, false, false), /明确确认/);
  writeFileSync(
    join(dir, 'alemon.upgrade.mjs'),
    `
 export const check=()=>true,backup=()=> 'snapshot',migrate=()=>{},verify=()=>false,rollback=(_,id)=>id==='snapshot';`
  );
  const plan = await planUpgrade(dir, ctx, false, true);
  await assert.rejects(plan.apply());
  assert.throws(() => assertCanMount('demo'));
  assert.ok(await plan.recover());
  assertCanMount('demo');
  writeFileSync(pkg, JSON.stringify({ alemonUpgrade: { mode: 'irreversible' } }));
  const bad = await planUpgrade(dir, ctx, false, true);
  await assert.rejects(bad.apply());
  assert.equal(await bad.recover(), false);
  assert.throws(() => assertCanMount('demo'));
  migrationJournal('demo', '');
});
test('observation requires samples and reacts once to consecutive errors', async () => {
  const { startObservation, observationPanel, observeHandler, reviewObservations } = await import('../lib/application/runtime/console/observation.js');
  startObservation('demo', '2', '1', true, 0);
  let calls = 0;
  const protect = async () => {
    calls++;
    return '保护';
  };
  await reviewObservations(protect, 300001);
  assert.equal(observationPanel()[0].state, '样本不足');
  for (let i = 0; i < 5; i++) observeHandler('demo', true);
  await reviewObservations(protect);
  await reviewObservations(protect);
  assert.equal(calls, 1);
});
test('abort cooperative task; terminate CPU-bound workers and child processes without reentry', async () => {
  const { schedulePanel, controlSchedule } = await import('../lib/application/runtime/schedule-store.js');
  const handler = join(dir, 'busy.mjs');
  writeFileSync(handler, "import {writeFileSync} from 'node:fs';export default ({data})=>{writeFileSync(data,'started');while(true){}}");
  for (const mode of ['worker', 'process', 'main']) {
    const id = fw.scheduleTask({
      name: 'busy',
      intervalMs: 60000,
      mode,
      timeout: mode === 'main' ? 200 : 1200,
      data: join(dir, mode + '-running'),
      graceMs: 30,
      pauseAfter: 1,
      handler: mode === 'main' ? ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) : handler
    });
    try {
      assert.ok(controlSchedule(id, 'run'));
      assert.equal(controlSchedule(id, 'run'), false);
      const row = () => schedulePanel().tasks.find(t => t.id === id);
      for (let i = 0; i < 100 && row().running; i++) await wait(20);
      assert.equal(row().running, false);
      if (mode !== 'main') assert.equal(readFileSync(join(dir, mode + '-running'), 'utf8'), 'started');
      assert.equal(row().status, 'paused');
      assert.equal(row().history[0].outcome, '超时后失败');
    } finally {
      fw.scheduleCancel(id);
    }
  }
  assert.throws(() => fw.scheduleTask({ name: 'not-safe', mode: 'main', intervalMs: 1000, retries: 1, handler: () => {} }), /幂等/);
});
test('live and ready probes distinguish startup and stopping; diagnostics require admin', async t => {
  const { default: Koa } = await import('koa');
  const { default: router } = await import('../lib/application/runtime/http/routers/router.js');
  const { markPhase } = await import('../lib/application/runtime/health.js');
  const { consoleSession } = await import('./console-session.mjs');
  const token = await consoleSession();
  const server = new Koa().use(router.routes()).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(r => server.once('listening', r));
  const status = async (path, key = '') => {
    const r = await fetch('http://127.0.0.1:' + server.address().port + '/health/' + path, { headers: { Authorization: key ? 'Bearer ' + key : '' } });
    await r.text();
    return r.status;
  };
  assert.equal(await status('live'), 200);
  assert.equal(await status('ready'), 503);
  markPhase('ready');
  assert.equal(await status('ready'), 200);
  for (const path of ['status', 'metrics']) {
    assert.equal(await status(path), 401);
    assert.equal(await status(path, token), 200);
  }
  markPhase('stopping');
  assert.equal(await status('live'), 503);
});
test('guard handles exits and event-loop stalls, boots safe and stops cleanly', async t => {
  const { supervise } = await import('../bin/guard.js');
  const fixture = join(dir, 'guard.mjs');
  writeFileSync(
    fixture,
    `
 if(process.env.ALEMON_SAFE_MODE==='1'){setInterval(()=>process.send({type:'alemon.heartbeat',phase:'safe'}),20);}
 else if(!process.env.ALEMON_GUARD_REASON)process.exit(1);
 else{process.send({type:'alemon.heartbeat',phase:'ready'});while(true){}}
 `
  );
  const states = [];
  const stop = supervise({ entry: fixture, grace: 1800, interval: 60, backoff: [10], killGrace: 70, onState: s => states.push(s) });
  t.after(stop);
  for (let i = 0; i < 220 && !states.some(s => s.safe); i++) await wait(30);
  assert.equal(states.length, 4);
  assert.equal(states[3].safe, true);
  assert.equal(states[3].reason, 'heartbeat-timeout');
  stop();
});
test('account readiness, token errors, rate limits and connection epochs are independent', async () => {
  const { recordReceipt, recordReply, reportAccount, accountHealth } = await import('../lib/application/runtime/console/account-health.js');
  const packet = id => ({ Platform: 'test', BotId: id, name: 'message.create', _sendSucceeded: true });
  const key = id => JSON.stringify(['test', id]);
  for (const id of ['A', 'B']) {
    const e = packet(id);
    reportAccount(key(id), { state: 'ready', heartbeatAcknowledged: true, capabilities: { sendPrivate: true } });
    assert.equal(accountHealth(key(id)).exchange, false);
    recordReceipt(e);
    recordReply(e);
    assert.equal(accountHealth(key(id)).exchange, true);
  }
  const late = packet('A');
  recordReceipt(late);
  for (const state of ['auth_failed', 'rate_limited', 'offline', 'connecting', 'ready']) {
    reportAccount(key('A'), { state });
    recordReply(late);
    assert.equal(accountHealth(key('A')).exchange, false);
    assert.equal(accountHealth(key('B')).exchange, true);
  }
  const failed = { ...packet('A'), _sendSucceeded: false, _sendAttempted: true };
  recordReceipt(failed);
  recordReply(failed);
  assert.ok(accountHealth(key('A')).failure);
  const reply = packet('A');
  recordReceipt(reply);
  recordReply(reply);
  assert.ok(accountHealth(key('A')).exchange);
});
test('real CLI safe boot stays loopback-only, skips business, allows authenticated repair', async t => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const { createServer } = await import('node:net');
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const port = socket.address().port;
  await new Promise(r => socket.close(r));
  const cfg = join(dir, 'repair.yaml');
  writeFileSync(cfg, 'serverPort: ' + port + '\napps: {fixture: true}\n');
  const entry = join(dir, 'business.mjs');
  writeFileSync(entry, "import {writeFileSync} from 'node:fs';writeFileSync('bad-start','started')");
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ main: 'business.mjs' }));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../bin/alemonc.js', import.meta.url)), 'start', '--safe'], {
    cwd: dir,
    env: { ...process.env, CFG_PATH: cfg, serverPort: String(port) },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let output = '';
  child.stderr.on('data', b => {
    output += String(b).slice(-2000);
  });
  t.after(async () => {
    if (child.exitCode === null && !child.signalCode) {
      const closed = once(child, 'exit');
      child.kill('SIGKILL');
      await closed;
    }
  });
  const poll = async condition => {
    for (let i = 0; i < 120 && !condition(); i++) {
      if (child.exitCode !== null) throw Error('safe exit ' + child.exitCode);
      await wait(50);
    }
    assert.ok(condition());
  };
  await poll(() => output.includes('安全模式'));
  const base = 'http://127.0.0.1:' + port;
  let token = '',
    revision = '';
  async function call(path, body, status = 200) {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: token ? 'Bearer ' + token : '', 'X-Console-Revision': revision },
      body: JSON.stringify(body)
    });
    assert.equal(res.status, status, path);
    const json = await res.json();
    return json.data ?? json;
  }
  await call('/health/ready', undefined, 503);
  await call('/health/live');
  const { id } = await call('/api/console/auth-code', {});
  await poll(() => /管理验证码：(\d{8})/.test(output));
  token = (await call('/api/console/auth-login', { method: 'code', id, value: output.match(/管理验证码：(\d{8})/)[1] })).token;
  assert.equal((await call('/health/status')).safe, true);
  revision = (await call('/api/system/state')).revision;
  await call('/api/system/plugin', { name: 'fixture', operation: 'reload' }, 403);
  await call('/api/system/ops-write', { op: 'batch', items: [] }, 403);
  await call('/api/system/plugin', { name: 'fixture', operation: 'disable' });
  assert.equal(existsSync(join(dir, 'bad-start')), false);
  assert.match(readFileSync(cfg, 'utf8'), /false/);
});
test('isolated prepare runs before switch; isolated success and idempotent retries', async () => {
  const { planUpgrade } = await import('../lib/application/runtime/console/upgrade.js');
  const marker = join(dir, 'prepared');
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ alemonUpgrade: { mode: 'code', prepare: true } }));
  writeFileSync(
    join(dir, 'alemon.prepare.mjs'),
    `import {writeFileSync} from 'node:fs';import {isMainThread} from 'node:worker_threads';export default ({data})=>{if(isMainThread)throw Error();writeFileSync(${JSON.stringify(
      marker
    )},data.name);};`
  );
  const plan = await planUpgrade(dir, { name: 'prepared', operationId: 'op', from: 'a', to: 'b' }, true, false);
  assert.equal(readFileSync(marker, 'utf8'), 'prepared');
  assert.ok(plan.safe);
  const { controlSchedule, schedulePanel } = await import('../lib/application/runtime/schedule-store.js');
  let tries = 0;
  const id = fw.scheduleTask({
    mode: 'main',
    intervalMs: 60000,
    name: 'retry',
    idempotent: true,
    retries: 1,
    handler: () => {
      if (++tries === 1) throw Error();
    }
  });
  try {
    controlSchedule(id, 'run');
    await wait(10);
    assert.equal(tries, 2);
    assert.equal(schedulePanel().tasks.find(r => r.id === id).history[0].outcome, '成功');
  } finally {
    fw.scheduleCancel(id);
  }
});
test('resource failure is visible and blocks a new generation until cleanup succeeds', async () => {
  const { openResources, releaseResources } = await import('../lib/application/runtime/resources.js');
  const { withAppContext } = await import('../lib/application/runtime/app-context.js');
  let fail = true;
  const name = 'release-test';
  withAppContext(name, () =>
    fw.trackResource(
      1,
      () => {
        if (fail) throw Error();
      },
      'listener'
    )
  );
  await assert.rejects(releaseResources(name));
  assert.throws(() => openResources(name));
  assert.equal(resourceReport().find(r => r.name === name).residual, 1);
  fail = false;
  await releaseResources(name);
  openResources(name);
  assert.equal(resourceReport().find(r => r.name === name).residual, 0);
});

test('a rejected replay cannot stall the next message or release a running handler early', { timeout: 5000 }, async t => {
  const app = new fw.ChildrenApp('replay-test');
  const router = fw.Router.create({ events: ['message.create'] });
  const entered = Promise.withResolvers();
  const hold = Promise.withResolvers();
  const last = Promise.withResolvers();
  const seen = [];
  router.use('replay', () => async event => {
    seen.push(event.MessageId);
    if (event.MessageId === 'slow') {
      entered.resolve();
      await hold.promise;
    } else {
      last.resolve();
    }
  });
  app.register({ responseRouter: router.define });
  app.on();
  t.after(() => { hold.resolve(); app.un(); });
  const events = createTestEvents();
  const event = messageId => events.groupMessage({ text: 'replay', messageId });
  const finish = beginHandover('replay-test', ['replay']);
  fw.onProcessor('message.create', Object.freeze(event('broken')));
  fw.onProcessor('message.create', event('slow'));
  fw.onProcessor('message.create', event('last'));
  finish(true);
  await entered.promise;
  await wait(20);
  assert.deepEqual(seen, ['slow']);
  hold.resolve();
  await last.promise;
  assert.deepEqual(seen, ['slow', 'last']);
  assert.equal(handovers().find(row => row.name === 'replay-test').pending, 0);
});

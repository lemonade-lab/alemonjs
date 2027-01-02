import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import * as dingSdk from 'dingtalk-stream';
import { WebSocketServer } from 'ws';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setImmediate as tick } from 'node:timers/promises';
import { createDriver as ding } from '../../packages/dingtalk/src/driver.ts';
import { createDriver as kf } from '../../packages/wechat-kf/src/driver.ts';

const config = { client_id: 'id', client_secret: 'secret', robot_code: 'bot', corp_id: 'corp', secret: 'secret', token: 't', encoding_aes_key: 'key' };
const sdk = {
  DWClient: class {
    registerCallbackListener(topic, cb) { this[topic] = cb; }
    socketCallBackResponse() {}
    disconnect() {}
  },
  TOPIC_ROBOT: 'robot',
  TOPIC_CARD: 'card',
  WXBizMsgCrypt: class {},
  XMLParser: class {}
};
const burst = fn => Array.from({ length: 32 }, fn);

for (const [name, create] of [['DingTalk', ding], ['WeChat KF', kf]]) {
  test(name + ' shares refresh per driver, never caches failures or merges business calls', async t => {
    let auth = 0;
    let calls = 0;
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (/accessToken|gettoken/.test(url.pathname)) {
        const n = ++auth;
        await tick();
        if (n === 1) throw Error('offline');
        if (n === 2) return Response.json({ expireIn: 7200, expires_in: 7200 });
        return Response.json({ accessToken: String(n), access_token: String(n), expireIn: 120, expires_in: 120 });
      }
      calls++;
      return Response.json({ token: options.headers['x-acs-dingtalk-access-token'] ?? url.searchParams.get('access_token') });
    });
    const a = create({ config }, sdk).client;
    const b = create({ config }, sdk).client;
    const request = () => a.request('test');
    for (const error of [/offline/, /token missing/]) {
      await Promise.all(burst(() => assert.rejects(request(), error)));
    }
    assert.equal(auth, 2);
    assert.equal(calls, 0);
    const results = await Promise.all(burst(request));
    assert.ok(results.every(r => r.token === '3'));
    assert.equal(auth, 3);
    assert.equal(calls, 32);
    assert.equal((await b.request('test')).token, '4');
    assert.equal((await request()).token, '3');
    now += 60000;
    await Promise.all(burst(request));
    assert.equal(auth, 5);
    assert.equal(calls, 66);
  });
}

test('DingTalk replies use only live matching sessions and fall back to proactive delivery', async t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const urls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url.hostname);
    return Response.json({ accessToken: 'token', expireIn: 7200, processQueryKey: 'sent' });
  });
  const d = ding({ config, emit() {}, ready() {} }, sdk);
  t.after(() => d.stop());
  d.client.stream.robot({
    headers: { messageId: 'frame' },
    data: JSON.stringify({ msgId: 'm', senderStaffId: 'u', sessionWebhook: 'https://oapi.dingtalk.com/robot/send', sessionWebhookExpiredTime: now + 60000 })
  });
  const send = () => d.actions['message.send']({ event: { MessageId: 'm', UserId: 'u', IsPrivate: true }, params: { format: [{ type: 'Text', value: 'hi' }] } });
  await send();
  assert.deepEqual(urls, ['oapi.dingtalk.com']);
  now += 60000;
  assert.equal((await send()).processQueryKey, 'sent');
  assert.deepEqual(urls.slice(1), ['api.dingtalk.com', 'api.dingtalk.com']);
});

test('WeChat KF serializes cursor updates, cancels retry on stop and resumes durable work', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wechat-kf-sync-'));
  const state = join(dir, 'state.json');
  const pending = [{ openKfid: 'kf', syncToken: 'n' }];
  await writeFile(state, JSON.stringify({ cursors: {}, pending }));
  const statuses = [];
  const d = kf({ config: { ...config, state_path: state, callback: { port: 0 } }, ready() {}, state: s => statuses.push(s) }, sdk);
  t.after(async () => {
    await d.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const cursors = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname.endsWith('/gettoken')) return Response.json({ access_token: 'token', expires_in: 7200 });
    cursors.push(JSON.parse(options.body).cursor);
    if (cursors.length === 1) throw Error('unavailable');
    await tick();
    return Response.json({ next_cursor: String(cursors.length) });
  });
  await Promise.all(burst(() => d.start()));
  await d.client.idle();
  assert.deepEqual(statuses, ['reconnecting']);
  await Promise.all(burst(() => d.stop()));
  assert.deepEqual(JSON.parse(await readFile(state, 'utf8')).pending, pending);
  await d.start();
  await d.client.idle();
  await Promise.all(burst(() => d.client.sync('kf')));
  assert.deepEqual(cursors, ['', '', ...Array.from({ length: 32 }, (_, i) => String(i + 2))]);
  assert.deepEqual(JSON.parse(await readFile(state, 'utf8')), { cursors: { kf: '34' }, pending: [] });
});

test('DingTalk only ACKs delivered frames and ignores callbacks after stop', () => {
  const ack = [];
  let fail = true;
  const driver = ding({ config, ready() {}, emit() { if (fail) throw Error('offline'); } }, sdk);
  const stream = driver.client.stream;
  stream.socketCallBackResponse = id => ack.push(id);
  const frame = { headers: { messageId: 'frame' }, data: JSON.stringify({ msgId: 'm', senderStaffId: 'user' }) };
  stream.robot({ ...frame, data: '{' });
  stream.robot(frame);
  stream.card(frame);
  assert.deepEqual(ack, []);
  fail = false;
  stream.robot(frame);
  stream.card({ ...frame, headers: { messageId: 'card' } });
  driver.stop();
  stream.robot(frame);
  assert.deepEqual(ack, ['frame', 'card']);
});

test('WeChat KF retries the failed page once after five seconds without losing the cursor', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wechat-kf-backoff-'));
  const state = join(dir, 'state.json');
  await writeFile(state, JSON.stringify({ cursors: { kf: 'saved' }, pending: [{ openKfid: 'kf' }] }));
  const statuses = [];
  const d = kf({ config: { ...config, state_path: state, callback: { port: 0 } }, ready() {}, state: s => statuses.push(s) }, sdk);
  t.after(async () => {
    await d.stop();
    await rm(dir, { recursive: true, force: true });
  });
  const cursors = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname.endsWith('/gettoken')) return Response.json({ access_token: 'token', expires_in: 7200 });
    cursors.push(JSON.parse(options.body).cursor);
    if (cursors.length === 1) return Response.json({ next_cursor: 'page2', has_more: 1 });
    if (cursors.length === 2) throw Error('offline');
    return Response.json({ next_cursor: 'done' });
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await d.start();
  await d.client.idle();
  t.mock.timers.tick(4999);
  assert.deepEqual(cursors, ['saved', 'page2']);
  t.mock.timers.tick(1);
  await d.client.idle();
  assert.deepEqual(cursors, ['saved', 'page2', 'page2']);
  assert.deepEqual(statuses, ['reconnecting', 'ready']);
  assert.deepEqual(JSON.parse(await readFile(state, 'utf8')), { cursors: { kf: 'done' }, pending: [] });
});

test('WeChat KF cancels queued restarts and isolates independent cursor queues', { timeout: 5000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'kf-lifecycle-'));
  const path = join(dir, 'state.json');
  let starts = 0;
  const d = kf({
    config: { ...config, state_path: path, callback: { port: 0 } },
    ready() { starts++; }
  }, sdk);
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  t.after(async () => {
    release();
    await d.stop();
    await rm(dir, { recursive: true, force: true });
  });
  await d.start();
  await Promise.all([d.stop(), d.start(), d.stop()]);
  assert.equal(starts, 1);
  await d.start();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.pathname.endsWith('/gettoken')) return Response.json({ access_token: 'token', expires_in: 7200 });
    const id = JSON.parse(options.body).open_kfid;
    calls.push(id);
    if (id === 'slow') await blocked;
    return Response.json({ next_cursor: id });
  });
  const slow = d.client.sync('slow');
  await tick();
  await d.client.sync('other');
  assert.deepEqual(calls, ['slow', 'other']);
  const stopping = d.stop();
  release();
  await assert.rejects(slow, /stopping/);
  await stopping;
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')).cursors, { other: 'other' });
});

test('DingTalk SDK can stop mid-handshake and reopen exactly once', { timeout: 5000 }, async t => {
  const server = createServer();
  const ws = new WebSocketServer({ noServer: true });
  const sockets = new Set();
  let handshakes = 0;
  server.on('upgrade', (req, socket, head) => {
    sockets.add(socket);
    if (++handshakes === 1) return;
    ws.handleUpgrade(req, socket, head, peer => peer.on('error', () => {}));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  class DWClient extends dingSdk.DWClient {
    async getEndpoint() {
      this.dw_url = `ws://127.0.0.1:${server.address().port}`;
      return this;
    }
  }
  let ready = 0;
  const d = ding({ config, ready() { ready++; } }, { ...dingSdk, DWClient });
  t.after(() => {
    d.stop();
    for (const socket of sockets) socket.destroy();
    ws.close();
    server.close();
  });
  const first = once(server, 'upgrade');
  const opening = Promise.all(burst(() => d.start()));
  await first;
  d.stop();
  await opening;
  assert.equal(ready, 0);
  await Promise.all(burst(() => d.start()));
  assert.equal(ready, 1);
  assert.equal(handshakes, 2);
  await d.start();
  assert.equal(handshakes, 2);
});

test('WeChat KF keeps a partially dispatched page pending when a handler stops the driver', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'kf-interrupted-page-'));
  const path = join(dir, 'state.json');
  const saved = { cursors: { kf: 'before' }, pending: [{ openKfid: 'kf' }] };
  await writeFile(path, JSON.stringify(saved));
  const received = [];
  const d = kf({
    config: { ...config, state_path: path, callback: { port: 0 } },
    ready() {},
    emit(event) {
      received.push(event.id);
      void d.stop();
    }
  }, sdk);
  t.after(async () => {
    await d.stop();
    await rm(dir, { recursive: true, force: true });
  });
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.pathname.endsWith('/gettoken')) return Response.json({ access_token: 'token', expires_in: 7200 });
    return Response.json({
      next_cursor: 'after',
      msg_list: ['first', 'second'].map(msgid => ({ origin: 3, external_userid: 'user', msgid, msgtype: 'text', text: { content: 'hello' } }))
    });
  });
  await d.start();
  await d.client.idle();
  await d.stop();
  assert.deepEqual(received, ['first']);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), saved);
});

import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import { WeChatClient } from '../../packages/wechat-clawbot/src/client.ts';
import { createDriver as heybox } from '../../packages/heybox/src/driver.ts';
import { createDriver as zulip } from '../../packages/zulip/src/driver.ts';

const logger = { info() {}, error() {}, warn() {}, debug() {} };
const burst = fn => Promise.all(Array.from({ length: 32 }, () => fn()));
const context = () => ({
  config: { token: 'fake', bot_id: 'bot', realm: 'https://example.invalid', email: 'bot', api_key: 'test' },
  states: [], messages: [],
  ready() { this.states.push('ready'); },
  state(s) { this.states.push(s); },
  emit(e) { this.messages.push(e); }
});

test('ClawBot ignores a retired poll and only advances the new cursor', async t => {
  const c = new WeChatClient({ logger });
  const calls = [], saved = [], messages = [];
  c.getUpdates = () => new Promise(resolve => calls.push(resolve));
  c.onSyncBufPersist = cursor => saved.push(cursor);
  c.onMessage(async m => messages.push(m.id));
  t.after(() => c.stopPolling());
  const first = c.startPolling();
  c.stopPolling();
  const second = c.startPolling();
  await burst(() => c.startPolling());
  assert.equal(calls.length, 2);
  calls[1]({ get_updates_buf: 'new', msgs: [{ id: 1 }] });
  await flush();
  calls[0]({ get_updates_buf: 'old', msgs: [{ id: 2 }] });
  await flush();
  assert.equal(c.syncBuf, 'new');
  assert.deepEqual(saved, ['new']);
  assert.deepEqual(messages, [1]);
  assert.equal(calls.length, 3);
  c.stopPolling();
  calls[2]({});
  await Promise.all([first, second]);
});

test('Heybox shares handshakes, ignores stale callbacks and cancels retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const peers = [];
  class Socket extends EventEmitter {
    static OPEN = 1;
    constructor() { super(); peers.push(this); }
    close() { this.emit('close'); }
    terminate() { this.close(); }
  }
  const ctx = context();
  const d = heybox(ctx, Socket);
  t.after(() => d.stop());
  await burst(d.start);
  assert.equal(peers.length, 1);
  const frame = JSON.stringify({ type: 5, data: { user_id: 1, msg_id: 'm', msg: 'ok' } });
  peers[0].emit('open');
  peers[0].emit('error', Error('lost'));
  peers[0].emit('close');
  await burst(d.start);
  t.mock.timers.tick(5000);
  assert.equal(peers.length, 2);
  peers[1].emit('open');
  peers[0].emit('message', frame);
  peers[0].emit('close');
  peers[1].emit('message', frame);
  assert.deepEqual(ctx.messages.map(m => m.text), ['ok']);
  peers[1].emit('close');
  d.stop();
  peers[1].emit('message', frame);
  t.mock.timers.tick(120000);
  assert.equal(peers.length, 2);
  assert.equal(ctx.messages.length, 1);
});

test('Zulip stops during backoff without leaking a queue', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let count = 0;
  const removed = [];
  const d = await zulip(context(), async () => ({
    callEndpoint: async () => ({ result: 'success', user_id: 1 }),
    queues: {
      register: async () => ({ result: 'success', queue_id: String(++count), last_event_id: 0 }),
      deregister: async q => removed.push(q.queue_id)
    },
    events: { retrieve: async () => { throw Error('offline'); } }
  }));
  await d.start();
  await flush();
  await d.stop();
  t.mock.timers.tick(60000);
  await flush();
  assert.equal(count, 1);
  assert.deepEqual(removed, ['1']);
});

test('ClawBot aborts the actual fetch, cancels backoff and permits re-login after expiry', async t => {
  const c = new WeChatClient({ logger });
  let signal;
  t.mock.method(globalThis, 'fetch', async (_url, options) => new Promise((resolve, reject) => {
    signal = options.signal;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const pending = c.startPolling();
  c.stopPolling();
  assert.equal(signal.aborted, true);
  await pending;

  let errors = 0;
  c.onError(() => { throw Error('observer failed'); });
  c.onError(async () => { errors++; throw Error('async observer failed'); });
  c.getUpdates = async () => { throw Error('offline'); };
  const retrying = c.startPolling();
  await flush();
  c.stopPolling();
  await retrying;
  assert.equal(errors, 1);

  let restarted;
  c.getUpdates = async () => { throw Object.assign(Error('expired'), { errcode: -14 }); };
  c.onSessionExpired(() => {
    c.getUpdates = async () => {
      c.stopPolling();
      return {};
    };
    restarted = c.startPolling();
  });
  await c.startPolling();
  assert.ok(restarted);
  await restarted;
});

test('ClawBot clears a stale cursor before expiring credentials and keeps dispatch concurrent', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const c = new WeChatClient({ logger });
  const cursors = [], saved = [], messages = [];
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  c.syncBuf = 'stale';
  c.onSyncBufPersist = buf => saved.push(buf);
  c.getUpdates = async cursor => {
    cursors.push(cursor);
    if (cursor === 'stale') throw Object.assign(Error('reset'), { errcode: -14 });
    return { get_updates_buf: 'ok', msgs: [{ id: 1 }, { id: 2 }] };
  };
  c.onMessage(async m => {
    messages.push(m.id);
    if (m.id === 1) await blocked;
    else c.stopPolling();
  });
  const polling = c.startPolling();
  await flush();
  assert.deepEqual(saved, ['']);
  t.mock.timers.tick(5000);
  await polling;
  assert.deepEqual(cursors, ['stale', '']);
  assert.deepEqual(saved, ['', 'ok']);
  assert.deepEqual(messages, [1, 2]);
  release();
});

test('Heybox survives handshake and heartbeat failures and resets backoff on open', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const peers = [];
  let attempts = 0;
  class Socket extends EventEmitter {
    static OPEN = 1;
    readyState = 1;
    constructor() {
      super();
      if (++attempts === 1) throw Error('handshake');
      peers.push(this);
    }
    send(frame, done) {
      assert.equal(frame, 'PING');
      this.late = done;
      if (this.broken) throw Error('unavailable');
    }
    terminate() { this.emit('close'); }
    close() { this.terminate(); }
  }
  const d = heybox(context(), Socket);
  t.after(() => d.stop());
  d.start();
  t.mock.timers.tick(5000);
  peers[0].emit('close');
  t.mock.timers.tick(9999);
  assert.equal(attempts, 2);
  t.mock.timers.tick(1);
  peers[1].emit('open');
  t.mock.timers.tick(30000);
  peers[1].late(Error('write failure'));
  t.mock.timers.tick(5000);
  peers[2].emit('open');
  peers[1].late(Error('retired'));
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(30000);
    peers[2].emit('message', 'PONG');
  }
  assert.equal(peers.length, 3);
  peers[2].broken = true;
  t.mock.timers.tick(30000);
  t.mock.timers.tick(5000);
  assert.equal(peers.length, 4);
});

test('Zulip recovers transport, registration and handler failures without duplicating confirmed events', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const ctx = context();
  let registrations = 0, fail = true;
  const calls = [], removed = [];
  const message = id => ({ type: 'message', id, message: { id, sender_id: id, content: String(id), type: 'stream', stream_id: 7 } });
  const client = {
    callEndpoint: async () => ({ result: 'success', user_id: 1 }),
    queues: {
      register: async () => {
        if (++registrations === 2) throw TypeError('register failed');
        return { result: 'success', queue_id: String(registrations), last_event_id: 0 };
      },
      deregister: async q => removed.push(q.queue_id)
    },
    events: { retrieve: async q => {
      calls.push([q.queue_id, q.last_event_id]);
      if (calls.length === 1) throw Error('transient');
      if (calls.length === 2) return { result: 'error', code: 'BAD_EVENT_QUEUE_ID' };
      if (calls.length <= 4) return { result: 'success', events: [message(1), message(2), message(3)] };
      return new Promise(() => {});
    } }
  };
  ctx.emit = m => {
    if (m.id === '3' && fail) { fail = false; throw Error('dispatch'); }
    ctx.messages.push(m.id);
  };
  const d = await zulip(ctx, async () => client);
  t.after(() => d.stop());
  await burst(d.start);
  await flush();
  for (const ms of [1000, 2000, 4000, 8000]) {
    t.mock.timers.tick(ms);
    await flush();
  }
  assert.deepEqual(calls, [['1', 0], ['1', 0], ['3', 0], ['3', 2], ['3', 3]]);
  assert.deepEqual(ctx.messages, ['2', '3']);
  assert.equal(ctx.states.at(-1), 'ready');
  await burst(d.stop);
  assert.deepEqual(removed, ['1', '3']);
});

test('Zulip discards a late registration and does not dispatch a stale long poll', async t => {
  const ctx = context();
  const registrations = [], polls = [], released = [];
  const d = await zulip(ctx, async () => ({
    callEndpoint: async () => ({ result: 'success', user_id: 1 }),
    queues: {
      register: () => new Promise(resolve => registrations.push(id => resolve({ result: 'success', queue_id: id, last_event_id: 0 }))),
      deregister: async q => released.push(q.queue_id)
    },
    events: { retrieve: () => new Promise(resolve => polls.push(resolve)) }
  }));
  t.after(() => d.stop());
  const old = d.start();
  await flush();
  await d.stop();
  const current = burst(d.start);
  await flush();
  registrations[1]('current');
  await current;
  registrations[0]('abandoned');
  await old;
  assert.deepEqual(released, ['abandoned']);
  assert.equal(polls.length, 1);
  await d.stop();
  const restarted = d.start();
  await flush();
  registrations[2]('new');
  await restarted;
  polls[0]({ result: 'success', events: [{ type: 'message', id: 5, message: { sender_id: 7, id: 5 } }] });
  await flush();
  assert.equal(ctx.messages.length, 0);
  assert.equal(polls.length, 2);
  await d.stop();
  assert.deepEqual(released, ['abandoned', 'current', 'new']);
});

test('Heybox uses one real WebSocket per start and closes during handshake safely', { timeout: 5000 }, async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const sockets = [];
  class LocalSocket extends WebSocket {
    constructor(_url, options) {
      super(`ws://127.0.0.1:${server.address().port}`, options);
      sockets.push(this);
    }
  }
  const ctx = context();
  const d = heybox(ctx, LocalSocket);
  t.after(() => {
    d.stop();
    for (const peer of server.clients) peer.terminate();
    server.close();
  });
  d.start();
  d.stop();
  const ready = once(server, 'connection');
  await burst(d.start);
  const [peer] = await ready;
  await once(sockets[1], 'open');
  assert.equal(sockets.length, 2);
  const message = once(sockets[1], 'message');
  peer.send(JSON.stringify({ type: 5, data: { user_id: 2, msg_id: 'id', msg: 'hi' } }));
  await message;
  assert.equal(ctx.messages[0].text, 'hi');
  const closed = once(peer, 'close');
  d.stop();
  await closed;
  assert.equal(ctx.states.at(-1), 'stopped');
});

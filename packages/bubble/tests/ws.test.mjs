import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';

async function until(condition) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await wait(5);
  }
  assert.fail(String(condition));
}

test('bubble gateway lifecycle', { timeout: 15000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'bubble-ws-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const url = 'ws://127.0.0.1:' + server.address().port + '/gateway?custom=1';
  process.env.CFG_PATH = join(dir, 'config.yaml');
  writeFileSync(process.env.CFG_PATH, JSON.stringify({ bubble: { token: 'test', URL: url, clientName: 'fixture', intent: ['MESSAGE_CREATE'] } }));
  const { BubbleClient } = await import('../lib/sdk/wss.js');
  const { getConfig, shutdownLogger } = await import('alemonjs');
  const client = new BubbleClient();
  const peers = [];
  const sockets = [];
  const emit = WebSocket.prototype.emit;
  t.mock.method(WebSocket.prototype, 'emit', function (name, ...args) {
    if (name === 'open' && this.url) sockets.push(this);
    return emit.call(this, name, ...args);
  });
  server.on('connection', (ws, req) => {
    const frames = [];
    ws.on('message', raw => frames.push(JSON.parse(raw.toString())));
    ws.on('error', () => {});
    peers.push({ ws, frames, req, send: frame => ws.send(JSON.stringify(frame)) });
  });
  t.after(async () => {
    client.stop();
    for (const ws of server.clients) ws.terminate();
    await new Promise(resolve => server.close(resolve));
    getConfig().dispose();
    await shutdownLogger();
    rmSync(dir, { recursive: true, force: true });
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = async ms => {
    t.mock.timers.tick(ms);
    await wait(15);
  };
  const burst = () => Promise.all(Array.from({ length: 32 }, () => client.connect()));
  await burst();
  await until(() => sockets.length === 1);
  await burst();
  await wait(10);
  assert.equal(peers.length, 1);
  const first = peers[0];
  first.ws.send('malformed');
  const received = [];
  client.on('MESSAGE_CREATE', async event => {
    received.push(event.id);
    if (event.id === 1) throw Error('fixture');
  });
  const hello = peer => peer.send({ op: 10, d: { heartbeat_interval: 30000 } });
  const dispatch = (peer, id) => peer.send({ op: 0, t: 'MESSAGE_CREATE', s: id, d: { id } });
  hello(first);
  hello(first);
  first.send({ op: 11 });
  assert.equal(first.req.headers.authorization, 'Bearer test');
  assert.equal(first.req.headers['x-client'], 'fixture');
  const ready = peer => peer.send({ op: 0, t: 'BOT_READY', s: 0, d: {} });
  ready(first);
  await until(() => first.frames.length === 2);
  assert.deepEqual(first.frames[1], { op: 30, d: { events: ['MESSAGE_CREATE'] } });
  client.sendSubscribe(['DM_MESSAGE_CREATE']);
  client.sendUnsubscribe(['MESSAGE_CREATE']);
  await until(() => first.frames.at(-1).op === 31);
  dispatch(first, 1);
  dispatch(first, 2);
  await until(() => received.length === 2);
  sockets[0].emit('error', Error('transport'));
  await until(() => sockets[0].readyState === WebSocket.CLOSED);
  await burst();
  await tick(2000);
  await until(() => sockets.length === 2);
  const second = peers[1];
  hello(second);
  ready(second);
  await until(() => second.frames.some(f => f.op === 30));
  assert.deepEqual(second.frames.find(f => f.op === 30).d.events, ['DM_MESSAGE_CREATE']);
  sockets[0].emit('close', 1006);
  sockets[0].emit('message', Buffer.from('{"op":0,"t":"MESSAGE_CREATE","d":{"id":99}}'));
  dispatch(second, 4);
  await until(() => received.length === 3);
  assert.deepEqual(received, [1, 2, 4]);
  await tick(30000);
  await until(() => sockets[1].readyState === WebSocket.CLOSED);
  client.stop();
  client.stop();
  const count = peers.length;
  await tick(120000);
  assert.equal(peers.length, count);
  await burst();
  await until(() => sockets.length === count + 1);
  // A TCP/WebSocket handshake without a gateway Hello must not hang forever.
  await tick(15000);
  await until(() => sockets.at(-1).readyState === WebSocket.CLOSED);
  client.stop();
  await tick(120000);
  assert.equal(peers.length, count + 1);
  await burst();
  await until(() => sockets.length === count + 2);
  const live = sockets.at(-1);
  live.send = () => { throw Error('write failed'); };
  client.sendSubscribe(['MESSAGE_CREATE']);
  await until(() => live.readyState === WebSocket.CLOSED);
  await tick(2000);
  await until(() => sockets.length === count + 3);
  // A gateway can acknowledge the heartbeat but never finish authentication.
  const stalled = peers.at(-1);
  stalled.send({ op: 10, d: { heartbeat_interval: 60000 } });
  await until(() => stalled.frames.length === 1);
  stalled.send({ op: 11 });
  await tick(30000);
  await until(() => sockets.at(-1).readyState === WebSocket.CLOSED);
  client.stop();
  client.sendUnsubscribe(['MESSAGE_CREATE']);
});

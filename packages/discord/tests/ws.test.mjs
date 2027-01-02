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

test('discord gateway lifecycle', { timeout: 15000 }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'discord-ws-'));
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const url = 'ws://127.0.0.1:' + server.address().port + '/gateway?custom=1';
  process.env.CFG_PATH = join(dir, 'config.yaml');
  writeFileSync(process.env.CFG_PATH, JSON.stringify({ discord: { token: 'test' } }));
  const { DCClient } = await import('../lib/sdk/wss.js');
  const { getConfig, shutdownLogger } = await import('alemonjs');
  const client = new DCClient();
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
  let calls = 0;
  const gateway = async () => {
    calls++;
    return { url };
  };
  let complete;
  client.gateway = signal => new Promise(resolve => {
    complete = () => resolve({ url });
    signal.addEventListener('abort', () => { calls++; });
  });
  const abandoned = client.connect();
  await Promise.resolve();
  client.stop();
  complete();
  await abandoned;
  assert.equal(calls, 1);
  calls = 0;
  client.gateway = gateway;
  const burst = () => Promise.all(Array.from({ length: 32 }, () => client.connect()));
  await burst();
  await until(() => sockets.length === 1);
  await burst();
  await wait(10);
  assert.equal(peers.length, 1);
  const first = peers[0];
  first.ws.send('malformed');
  assert.equal(calls, 1);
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
  first.send({ op: 0, t: 'READY', s: 0, d: { session_id: 'one', resume_gateway_url: url.replace('/gateway', '/resume') } });
  await until(() => first.frames.length === 2);
  assert.equal(first.frames[1].op, 2);
  assert.equal(first.frames[1].d.token, 'Bot test');
  assert.match(first.req.url, /custom=1&v=10&encoding=json/);
  dispatch(first, 1);
  dispatch(first, 2);
  await until(() => received.length === 2);
  let lateWrite;
  sockets[0].send = (_frame, done) => { lateWrite = done; };
  first.send({ op: 1 });
  await until(() => !!lateWrite);
  sockets[0].emit('error', Error('transport'));
  await until(() => sockets[0].readyState === WebSocket.CLOSED);
  await burst();
  await tick(2000);
  await until(() => sockets.length === 2);
  const second = peers[1];
  hello(second);
  await until(() => second.frames.length === 2);
  assert.match(second.req.url, /^\/resume\?/);
  assert.equal(second.frames[1].op, 6);
  assert.equal(second.frames[1].d.seq, 2);
  second.send({ op: 0, t: 'RESUMED', s: 3, d: {} });
  lateWrite(Error('old socket closed'));
  sockets[0].emit('close', 1006);
  sockets[0].emit('message', Buffer.from('{"op":0,"t":"MESSAGE_CREATE","d":{"id":99}}'));
  dispatch(second, 4);
  await until(() => received.length === 3);
  assert.deepEqual(received, [1, 2, 4]);
  await tick(30000);
  await until(() => sockets[1].readyState === WebSocket.CLOSED);
  await tick(2000);
  await until(() => sockets.length === 3);
  hello(peers[2]);
  await until(() => peers[2].frames.length === 2);
  peers[2].send({ op: 9, d: false });
  await until(() => sockets[2].readyState === WebSocket.CLOSED);
  await tick(4000);
  await until(() => sockets.length === 4);
  hello(peers[3]);
  await until(() => peers[3].frames.length === 2);
  assert.equal(peers[3].frames[1].op, 2);
  assert.equal(peers[3].frames[0].d, null);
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
  // Discovery failures back off; an obsolete lookup cannot replace a new live socket.
  client.gateway = async () => { throw new Error('gateway unavailable'); };
  await burst();
  client.gateway = gateway;
  await tick(2000);
  await until(() => sockets.length === count + 2);
  client.stop();
  await until(() => sockets.at(-1).readyState === WebSocket.CLOSED);
  client.gateway = () => new Promise(resolve => { complete = () => resolve({ url }); });
  const old = client.connect();
  await Promise.resolve();
  client.stop();
  client.gateway = gateway;
  await burst();
  await until(() => sockets.length === count + 3);
  complete();
  await old;
  await wait(15);
  assert.equal(peers.length, count + 3);
});

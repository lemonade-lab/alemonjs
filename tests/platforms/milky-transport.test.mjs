import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, Server } from 'node:http';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { MilkyClient } from '../../packages/milky/src/sdk/client.ts';

const until = async check => {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await wait(5);
  }
  assert.fail('transport timeout');
};
const burst = client => {
  for (let i = 0; i < 32; i++) client.connect();
};
const login = id => ({ retcode: 0, data: { uin: id } });
const host = '127.0.0.1';

test('Milky WS shares open, ignores late login, recovers from failed login and lost pong', async t => {
  const server = new WebSocketServer({ host, port: 0, autoPong: false });
  await once(server, 'listening');
  const peers = [];
  server.on('connection', ws => {
    peers.push(ws);
    ws.on('error', () => {});
  });
  const client = new MilkyClient({ host, port: server.address().port, reconnect_interval: 0.015, heartbeat: 0.15 });
  t.after(() => {
    client.close();
    for (const peer of peers) peer.terminate();
    server.close();
  });
  let finish;
  let attempts = 0;
  const ready = [];
  const events = [];
  client.getLoginInfo = async () => {
    if (++attempts === 1) return new Promise(resolve => { finish = resolve; });
    if (attempts === 2) throw Error('login unavailable');
    return login(attempts);
  };
  client.on('READY', event => ready.push(event.self_id));
  client.on('EVENT', async event => {
    events.push(event.id);
    if (event.id === 1) throw Error('async handler failed');
  });
  burst(client);
  await until(() => !!finish);
  assert.equal(peers.length, 1);
  peers[0].terminate();
  await until(() => client.getConnectionStatus().state === 'offline');
  burst(client);
  await until(() => ready.length === 1);
  assert.equal(peers.length, 3);
  finish(login(1));
  let pings = 0;
  peers[2].on('ping', () => {
    if (++pings <= 2) peers[2].send(JSON.stringify({ event_type: 'message_receive', id: pings + 2 }));
  });
  peers[2].send('invalid');
  for (const id of [1, 2]) peers[2].send(JSON.stringify({ event_type: 'message_receive', id }));
  await until(() => events.length === 2);
  assert.deepEqual(events, [1, 2]);
  assert.deepEqual(ready, ['3']);
  assert.equal(client.getConnectionStatus().selfId, '3');
  await until(() => events.length === 4 || peers.length > 3);
  assert.deepEqual(events, [1, 2, 3, 4]);
  assert.equal(peers.length, 3);
  await until(() => peers.length === 4 && ready.length === 2);
  peers[3].terminate();
  await until(() => client.getConnectionStatus().state === 'offline');
  client.close();
  client.close();
  await wait(100);
  assert.equal(peers.length, 4);
});

test('Milky SSE rejects 503, handles fragmented data, replaces dead streams and ignores stale login', async t => {
  const streams = [];
  const server = createServer((req, res) => {
    streams.push(res);
    if (streams.length === 1) return res.writeHead(503).end();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders();
  });
  server.listen(0, host);
  await once(server, 'listening');
  const client = new MilkyClient({ host, port: server.address().port, connection: 'sse', reconnect_interval: 0.01 });
  t.after(() => {
    client.close();
    server.closeAllConnections();
    server.close();
  });
  let finish;
  client.getLoginInfo = async () => finish ? login(2) : new Promise(resolve => { finish = resolve; });
  const events = [];
  client.on('EVENT', event => events.push(event.id));
  burst(client);
  await until(() => !!finish);
  assert.equal(streams.length, 2);
  streams[1].end();
  await until(() => client.getConnectionStatus().state === 'ready');
  finish(login(1));
  streams[2].write('data: broken\n\ndata: {"event_type":');
  streams[2].write('"message_receive","id":2}\r\n\r\n');
  await until(() => events.length === 1);
  assert.deepEqual(events, [2]);
  assert.equal(client.getConnectionStatus().selfId, '2');
  client.close();
  await wait(100);
  assert.equal(streams.length, 3);
  assert.equal(client.getConnectionStatus().state, 'offline');
});

test('Milky webhook keeps authentication, receipt and close semantics', async t => {
  let server;
  const listen = Server.prototype.listen;
  t.mock.method(Server.prototype, 'listen', function (...args) {
    server = this;
    return listen.apply(this, args);
  });
  const client = new MilkyClient({ host, port: 80, connection: 'webhook', webhook_port: 0, access_token: 'test' });
  t.after(() => client.close());
  client.getLoginInfo = async () => login(1);
  const events = [];
  client.on('EVENT', e => events.push(e.id));
  burst(client);
  await until(() => client.getConnectionStatus().state === 'ready');
  const post = (token, body) => fetch(`http://${host}:${server.address().port}/milky`, {
    method: 'POST', headers: { Authorization: token }, body
  });
  assert.equal((await post('invalid', '{}')).status, 401);
  assert.equal((await post('test', '{')).status, 400);
  const res = await post('Bearer test', JSON.stringify({ event_type: 'message_receive', id: 1 }));
  assert.deepEqual(await res.json(), { status: 'ok', retcode: 0, data: {} });
  assert.deepEqual(events, [1]);
  client.close();
  assert.equal(server.listening, false);
});

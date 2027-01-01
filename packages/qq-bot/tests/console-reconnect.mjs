import assert from 'node:assert/strict';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import { QQBotRegistry } from '../lib/sdk/registry.js';
import { getConfig, shutdownLogger } from 'alemonjs';

const gateway = new WebSocketServer({ host: '127.0.0.1', port: 0 });
await once(gateway, 'listening');
const connected = [];
const heartbeats = { a: 0, b: 0 };
gateway.on('connection', (ws, req) => {
  const id = req.url.slice(1);
  connected.push(id);
  ws.send(JSON.stringify({ op: 10, d: { heartbeat_interval: 300 } }));
  ws.on('message', raw => {
    const packet = JSON.parse(raw.toString());
    if (packet.op === 1) {
      heartbeats[id]++;
      ws.send(JSON.stringify({ op: 11, d: null }));
    }
    if (packet.op === 2 || packet.op === 6) {
      ws.send(JSON.stringify({ op: 0, t: packet.op === 2 ? 'READY' : 'RESUMED', s: 42, d: { session_id: 'session-' + id } }));
    }
  });
});
let dispatch;
const registry = new QQBotRegistry('b', {
  send() {},
  onapis() {},
  onactions(fn) {
    dispatch = fn;
  }
});
async function until(test) {
  for (let n = 0; n < 100; n++) {
    if (test()) return;
    await delay(50);
  }
  assert.fail('gateway did not become ready');
}
try {
  for (const id of ['a', 'b']) {
    const bot = registry.add(id, { app_id: id, secret: 'test', intents: [] });
    bot.getAuthentication = async () => ({ access_token: 'test', expires_in: 3600 });
    bot.gateway = async () => ({ url: 'ws://127.0.0.1:' + gateway.address().port + '/' + id });
    await bot.connect();
  }
  const bothReady = () => registry.getConnectionStatus().bots.every(b => b.state === 'ready');
  await until(() => bothReady() && heartbeats.a && heartbeats.b);
  assert.ok(registry.getConnectionStatus().bots.every(b => b.capabilities.healthCheck && b.capabilities.reconnectByBotId));
  const before = { ...heartbeats };
  const instance = registry.getConnectionStatus('a').bots[0].reconnectInstance;
  const [reply] = await new Promise(resolve => dispatch({ action: 'connection.reconnect', payload: { Platform: 'qq-bot', BotId: 'a', instance } }, resolve));
  assert.equal(reply.code, 2000);
  await until(() => bothReady() && heartbeats.a > before.a && heartbeats.b > before.b);
  assert.equal(connected.filter(id => id === 'a').length, 2);
  assert.equal(connected.filter(id => id === 'b').length, 1);
  console.log('two local sockets passed', connected, heartbeats);
} finally {
  await registry.disconnect();
  for (const socket of gateway.clients) socket.terminate();
  gateway.close();
  getConfig().dispose();
  await shutdownLogger();
}

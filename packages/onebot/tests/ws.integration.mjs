import assert from 'node:assert/strict';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { consume, OneBotAPI } from '../lib/sdk/api.js';
import { rejectPendingActions, actionResolves } from '../lib/sdk/config.js';
import { OneBotClient } from '../lib/sdk/wss.js';

globalThis.logger = { info() {}, warn() {}, error() {} };

const waitFor = async (predicate, label) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await delay(20);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const listen = async options => {
  const server = new WebSocketServer(options);
  await new Promise(resolve => server.once('listening', resolve));
  const address = server.address();
  return { server, url: `ws://127.0.0.1:${address.port}` };
};

const close = async (client, server) => {
  client.__ws?.terminate();
  await new Promise(resolve => server.close(resolve));
};

const freePort = async () =>
  new Promise(resolve => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

const v12Forward = async () => {
  let enabled = false;
  const requests = [];
  const { server, url } = await listen({
    port: 0,
    handleProtocols: protocols => (protocols.has('12') ? '12' : false)
  });
  server.on('connection', ws => {
    ws.send(
      JSON.stringify({
        type: 'meta',
        detail_type: 'connect',
        self: { platform: 'qq', user_id: '9007199254740993' },
        version: { onebot_version: '12', impl: 'fixture' }
      })
    );
    ws.on('message', raw => {
      const request = JSON.parse(raw.toString());
      requests.push(request);
      const data = request.action === 'get_supported_actions' ? (enabled ? ['set_group_name'] : []) : { action: request.action };
      ws.send(JSON.stringify({ retcode: 0, data, echo: request.echo }));
    });
  });
  const client = new OneBotClient({ url, access_token: '', reverse_enable: false, reverse_port: 0, version: 12 });
  client.connect();
  await waitFor(() => client.getConnectionStatus().state === 'ready', 'v12 connection');
  assert.deepEqual(client.getConnectionStatus().bots, [{ id: 'qq:9007199254740993', platform: 'qq', userId: '9007199254740993', online: true }]);
  assert.deepEqual(await client.getV12Status(), { action: 'get_status' });
  const self = { platform: 'qq', user_id: '9007199254740993' };
  await assert.rejects(client.renameV12Group('g', '新名称', self), /未声明/);
  assert.equal(
    requests.some(r => r.action === 'set_group_name'),
    false
  );
  enabled = true;
  assert.equal(await client.supportsGroupRename(self), true);
  await client.renameV12Group('g', '新名称', self);
  assert.deepEqual(requests.at(-1).self, self);
  assert.deepEqual(requests.at(-1).params, { group_id: 'g', group_name: '新名称' });
  assert.equal(requests.at(-1).action, 'set_group_name');
  await close(client, server);
};

const v12Roster = async () => {
  const { server, url } = await listen({ port: 0 });
  const requests = [];
  const primary = { platform: 'qq', user_id: '42' };
  const secondary = { platform: 'chat', user_id: 'bot:42' };
  let socket;
  const update = (bots, good = true) =>
    socket.send(
      JSON.stringify({
        type: 'meta',
        detail_type: 'status_update',
        status: { good, bots }
      })
    );
  server.on('connection', ws => {
    socket = ws;
    ws.send(JSON.stringify({ type: 'meta', detail_type: 'connect', version: { onebot_version: '12' } }));
    update([
      { self: primary, online: true },
      { self: secondary, online: true }
    ]);
    ws.on('message', raw => {
      const request = JSON.parse(raw.toString());
      requests.push(request);
      const data = request.action === 'upload_file' ? { file_id: 'fixture-image' } : {};
      ws.send(JSON.stringify({ retcode: 0, data, echo: request.echo }));
    });
  });
  const client = new OneBotClient({ url, access_token: '', reverse_enable: false, reverse_port: 0, version: 12 });
  client.connect();
  const online = () =>
    client
      .getConnectionStatus()
      .bots.filter(bot => bot.online)
      .map(bot => bot.id);
  try {
    await waitFor(() => online().length === 2, 'v12 status.bots without top-level self');
    assert.equal(client.getConnectionStatus().state, 'ready');
    await assert.rejects(client.getV12GroupList(), /多个/);
    await client.sendV12Message('group', 'g', [{ type: 'ImageURL', value: 'https://example.invalid/mock.png' }], () => '', secondary);
    assert.deepEqual(
      requests.map(r => [r.action, r.self]),
      [
        ['upload_file', secondary],
        ['send_message', secondary]
      ]
    );
    assert.equal(requests[1].params.message[0].data.file_id, 'fixture-image');
    await client.sendV12Message('private', 'u', [{ type: 'Text', value: 'reply test' }], () => '', secondary, 'source-1');
    assert.deepEqual(requests.at(-1).params.message, [
      { type: 'reply', data: { message_id: 'source-1' } },
      { type: 'text', data: { text: 'reply test' } }
    ]);
    await client.getV12GroupList(secondary);
    assert.deepEqual(requests.at(-1).self, secondary);
    update([{ self: primary, online: false }]);
    await waitFor(() => online().length === 1, 'partial roster');
    assert.deepEqual(online(), ['chat:bot:42']);
    await assert.rejects(client.getV12GroupList(primary), /离线/);
    await assert.rejects(client.getV12GroupList({ platform: 'qq', user_id: 'missing' }), /不存在/);
    await client.getV12GroupList();
    assert.deepEqual(requests.at(-1).self, secondary);
    update([], false);
    await waitFor(() => !online().length, 'implementation offline');
    await assert.rejects(client.getV12GroupList(secondary), /不可用/);
    update([]);
    await waitFor(() => online().length === 1, 'implementation recovered');
    assert.deepEqual(online(), ['chat:bot:42']);
    assert.equal(requests.length, 5);
  } finally {
    await close(client, server);
  }
  await waitFor(() => !online().length, 'disconnected roster');
};

const handshakeRecovery = async () => {
  let attempts = 0;
  const { server, url } = await listen({
    port: 0,
    verifyClient(_info, done) {
      if (++attempts === 1) done(false, 503, 'busy');
      else done(true);
    }
  });
  server.on('connection', ws => ws.send(JSON.stringify({ post_type: 'meta_event', meta_event_type: 'lifecycle', self_id: '1' })));
  const client = new OneBotClient({ url, access_token: '', reverse_enable: false, reverse_port: 0, version: 11 });
  client.connect();
  await waitFor(() => client.getConnectionStatus().state === 'ready', 'retry after HTTP 503');
  assert.equal(attempts, 2);
  await close(client, server);
};

const v12Fallback = async () => {
  const { server, url } = await listen({ port: 0 });
  server.on('connection', ws => ws.send(JSON.stringify({ post_type: 'meta_event', meta_event_type: 'lifecycle', self_id: '1' })));
  const client = new OneBotClient({ url, access_token: '', reverse_enable: false, reverse_port: 0, version: 12 });
  client.connect();
  await waitFor(() => client.getConnectionStatus().fallback && client.getConnectionStatus().state === 'ready', 'v11 fallback');
  const status = client.getConnectionStatus();
  assert.equal(status.activeVersion, 11);
  assert.equal(status.fallback, true);
  await close(client, server);
};

const v12Reverse = async () => {
  const port = await freePort();
  const client = new OneBotClient({ url: '', access_token: 'secret', reverse_enable: true, reverse_port: port, version: 12 });
  client.connect();
  await delay(30);
  const rejected = new WebSocket(`ws://127.0.0.1:${port}`, ['12']);
  await new Promise(resolve => rejected.once('close', resolve));
  const remote = new WebSocket(`ws://127.0.0.1:${port}`, ['12'], { headers: { Authorization: 'Bearer secret' } });
  await new Promise((resolve, reject) => {
    remote.once('open', resolve);
    remote.once('error', reject);
  });
  remote.send(
    JSON.stringify({
      type: 'meta',
      detail_type: 'connect',
      self: { platform: 'qq', user_id: '2' },
      version: { onebot_version: '12' }
    })
  );
  await waitFor(() => client.getConnectionStatus().state === 'ready', 'authenticated reverse v12 connection');
  assert.equal(client.getConnectionStatus().bots[0]?.id, 'qq:2');
  const uploaded = new Promise(resolve => remote.once('message', data => resolve(JSON.parse(data.toString()))));
  const pending = assert.rejects(
    client.sendV12Message('private', 'user', [{ type: 'ImageURL', value: 'https://example.invalid/a.png' }], () => ''),
    /连接已更换/
  );
  assert.equal((await uploaded).action, 'upload_file');
  const replacement = new WebSocket(`ws://127.0.0.1:${port}`, ['12'], { headers: { Authorization: 'Bearer secret' } });
  const sent = [];
  replacement.on('message', data => sent.push(JSON.parse(data.toString())));
  await new Promise(resolve => replacement.once('open', resolve));
  replacement.send(JSON.stringify({ type: 'meta', detail_type: 'connect', version: { onebot_version: '12' }, self: { platform: 'qq', user_id: '3' } }));
  await pending;
  await waitFor(() => client.getConnectionStatus().bots[0]?.id === 'qq:3', 'replacement roster');
  assert.deepEqual(sent, []);
  replacement.terminate();
};

async function isolatedReceipts() {
  const client = new OneBotAPI();
  let echo;
  const socket = {
    readyState: WebSocket.OPEN,
    send(raw) {
      echo = JSON.parse(raw).echo;
    }
  };
  client.__ws = socket;
  const response = client.sendGroupMessage({ group_id: '17', message: [] });
  consume({ echo, retcode: 0, data: 'wrong' }, {});
  rejectPendingActions(Error('other socket'), {});
  consume({ echo, retcode: 0, data: 'right' }, socket);
  assert.equal(await response, 'right');
  const queued = client.sendPrivateMessage({ user_id: '1', message: [] });
  consume({ echo, retcode: 1, status: 'async' }, socket);
  await assert.rejects(queued, /未确认/);
  let expire;
  const schedule = globalThis.setTimeout;
  let late;
  try {
    globalThis.setTimeout = callback => {
      expire = callback;
      return 1;
    };
    late = client.sendGroupMessage({ group_id: '17', message: [] });
  } finally {
    globalThis.setTimeout = schedule;
  }
  expire();
  await assert.rejects(late, /超时/);
  consume({ echo, retcode: 0, data: 'late' }, socket);
  assert.equal(actionResolves.size, 0);
}

async function synchronousSettlement() {
  const client = new OneBotAPI();
  const timers = new Set();
  const schedule = globalThis.setTimeout;
  const cancel = globalThis.clearTimeout;
  try {
    globalThis.setTimeout = fn => {
      timers.add(fn);
      return fn;
    };
    globalThis.clearTimeout = timer => timers.delete(timer);
    const socket = { readyState: WebSocket.OPEN };
    client.__ws = socket;
    const send = () => client.send({ action: 'get_status' });
    socket.send = (_, done) => done(Error('failed'));
    await Promise.all(Array.from({ length: 100 }, () => assert.rejects(send(), /failed/)));
    socket.send = () => { throw Error('throw'); };
    await assert.rejects(send(), /throw/);
    const circular = { action: 'get_status' };
    circular.self = circular;
    await assert.rejects(client.send(circular), TypeError);
    socket.send = (raw, done) => {
      const { echo } = JSON.parse(raw);
      consume({ echo, retcode: 0, data: 'first' }, socket);
      done(Error('late'));
      consume({ echo, retcode: 0, data: 'second' }, socket);
    };
    assert.equal(await send(), 'first');
    socket.send = () => rejectPendingActions(Error('closed'), socket);
    await assert.rejects(send(), /closed/);
    assert.equal(timers.size, 0);
    assert.equal(actionResolves.size, 0);
  } finally {
    globalThis.setTimeout = schedule;
    globalThis.clearTimeout = cancel;
  }
}

try {
  await synchronousSettlement();
  await isolatedReceipts();
  await v12Roster();
  await v12Forward();
  await v12Fallback();
  await v12Reverse();
  await handshakeRecovery();
  console.log('OneBot WebSocket integration fixtures passed');
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  // Reconnect timers deliberately exist in the client; this fixture owns its process.
  process.exit(process.exitCode ?? 0);
}

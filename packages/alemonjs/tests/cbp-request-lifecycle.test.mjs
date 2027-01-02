import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter, once } from 'node:events';
import { WebSocketServer } from 'ws';
import { parse, stringify } from 'flatted';

globalThis.__client_loaded = true;
globalThis.__config = { value: {}, argv: {}, onWatch: () => () => {}, dispose() {} };
const { ResultCode, shutdownLogger } = await import('../lib/index.js');
const { cbpClient } = await import('../lib/application/runtime/cbp/connects/client.js');
const { sendAction } = await import('../lib/application/runtime/cbp/processor/actions.js');
const { sendAPI } = await import('../lib/application/runtime/cbp/processor/api.js');
const { setDirectSend } = await import('../lib/application/runtime/cbp/processor/transport.js');
const registry = await import('../lib/application/runtime/cbp/processor/request-registry.js');
const { createActionResponseEnvelope, createApiResponseEnvelope } = await import('../lib/common/cbp/normalize.js');
const { timeoutTime, reconnectInterval } = await import('../lib/common/cbp/constants.js');
const request = () => ({ action: 'me.info', payload: { Platform: 'fixture', key: 'me.info', params: [] } });
const ok = [{ code: ResultCode.Ok, message: 'ok', data: 42 }];
const empty = () => {
  for (const kind of ['api', 'action']) {
    assert.equal(registry[kind + 'RequestResolves'].size, 0);
    assert.equal(registry[kind + 'RequestTimeouts'].size, 0);
  }
};
test.after(() => shutdownLogger());

test('synchronous IPC response wins over duplicate responses, backpressure and late write errors', async t => {
  const send = process.send;
  const previous = process.env.__ALEMON_IPC;
  const listeners = new Set(process.listeners('message'));
  t.after(() => {
    if (send) process.send = send;
    else delete process.send;
    if (previous === undefined) delete process.env.__ALEMON_IPC;
    else process.env.__ALEMON_IPC = previous;
    for (const fn of process.listeners('message')) if (!listeners.has(fn)) process.off('message', fn);
  });
  process.env.__ALEMON_IPC = '1';
  process.send = (packet, done) => {
    if (packet.type !== 'ipc:data') return true;
    const { type, id } = packet.data;
    const action = type === 'action.req';
    const data = { actionId: id, apiId: id };
    const reply = action ? createActionResponseEnvelope : createApiResponseEnvelope;
    const wrong = action ? createApiResponseEnvelope : createActionResponseEnvelope;
    const emit = envelope => process.emit('message', { type: 'ipc:data', data: envelope });
    emit(wrong(data, []));
    emit(reply(data, ok));
    emit(reply(data, []));
    queueMicrotask(() => done(Error('late failure')));
    return false;
  };
  cbpClient('unused');
  cbpClient('unused');
  const results = await Promise.all(Array.from({ length: 64 }, (_, i) => (i % 2 ? sendAPI : sendAction)(request())));
  for (const value of results) assert.deepEqual(value, ok);
  empty();
});

test('direct disconnect, synchronous failure, timeout and late responses are single settlement', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => setDirectSend(null));
  setDirectSend(() => { throw Error('write failed'); });
  await assert.rejects(sendAction(request()), /write failed/);
  empty();
  const first = () => true;
  setDirectSend(first);
  const old = sendAPI(request());
  const second = () => true;
  setDirectSend(second);
  assert.equal((await old)[0].code, ResultCode.Fail);
  const req = request();
  const pending = sendAPI(req);
  registry.completeRequest('api', req.apiId, first, ok);
  t.mock.timers.tick(timeoutTime - 1);
  assert.equal(registry.apiRequestResolves.size, 1);
  t.mock.timers.tick(1);
  registry.completeRequest('api', req.apiId, second, ok);
  assert.equal((await pending)[0].code, ResultCode.Fail);
  empty();
});

test('a closing WebSocket only cancels its own requests, including write callback errors', async t => {
  const previous = global.chatbotClient;
  t.after(() => { global.chatbotClient = previous; });
  const socket = () => Object.assign(new EventEmitter(), { send(_frame, callback) { this.done = callback; } });
  const a = global.chatbotClient = socket();
  const old = sendAction(request());
  const b = global.chatbotClient = socket();
  const next = sendAction(request());
  a.emit('close');
  a.done(Error('stale'));
  assert.equal((await old)[0].code, ResultCode.Fail);
  assert.equal(registry.actionRequestResolves.size, 1);
  b.done(Error('failed'));
  assert.equal((await next)[0].code, ResultCode.Fail);
  empty();
});

test('real CBP WebSocket replacement rejects old work and accepts the new reply', { timeout: 5000 }, async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const peers = [];
  server.on('connection', ws => peers.push(ws));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    const ws = global.chatbotClient;
    delete global.chatbotClient;
    ws?.terminate();
    for (const peer of server.clients) peer.terminate();
    server.close();
  });
  const connect = () => new Promise(open => cbpClient(`ws://127.0.0.1:${server.address().port}`, { open }));
  await connect();
  const old = global.chatbotClient;
  assert.throws(() => cbpClient('invalid url'));
  assert.equal(global.chatbotClient, old);
  const received = once(peers[0], 'message');
  const abandoned = sendAPI(request());
  await received;
  await connect();
  assert.equal((await abandoned)[0].code, ResultCode.Fail);
  const packet = once(peers[1], 'message');
  const pending = sendAction(request());
  const id = parse((await packet)[0].toString()).id;
  old.emit('message', stringify(createActionResponseEnvelope({ actionId: id }, [])));
  old.emit('close', 1006);
  peers[1].send(stringify(createActionResponseEnvelope({ actionId: id }, ok)));
  assert.deepEqual(await pending, ok);
  empty();
});

test('direct peer replacement retires outstanding requests before the next peer replies', { timeout: 5000 }, async t => {
  const { createDirectClient, createDirectServer, generateSocketPath } = await import('../lib/common/direct-channel.js');
  const path = generateSocketPath();
  const server = await createDirectServer(path, data => {
    registry.completeRequest('api', data.replyTo, server.send, data.results);
  }, () => registry.disconnectRequests(server.send));
  setDirectSend(server.send);
  let first, second;
  t.after(() => {
    setDirectSend(null);
    first?.close();
    second?.close();
    server.close();
  });
  const received = Promise.withResolvers();
  first = await createDirectClient(path, data => received.resolve(data));
  const waitForPeer = async () => {
    while (!server.send({ probe: true })) await new Promise(resolve => setImmediate(resolve));
  };
  await waitForPeer();
  await received.promise;
  const pending = sendAPI(request());
  first.close();
  assert.equal((await pending)[0].code, ResultCode.Fail);
  const connected = Promise.withResolvers();
  second = await createDirectClient(path, data => {
    if (data.probe) connected.resolve();
    else second.send({ replyTo: data.id, results: ok });
  });
  await waitForPeer();
  await connected.promise;
  assert.deepEqual(await sendAPI(request()), ok);
  empty();
});

test('overlapping direct peers cannot force each other into reconnect loops or deliver stale replies', { timeout: 5000 }, async t => {
  const { createDirectClient, createDirectServer, generateSocketPath } = await import('../lib/common/direct-channel.js');
  const { setTimeout: delay } = await import('node:timers/promises');
  const path = generateSocketPath();
  let disconnects = 0;
  const frames = [];
  const server = await createDirectServer(path, frame => frames.push(frame), () => disconnects++);
  let a, b;
  t.after(() => { a?.close(); b?.close(); server.close(); });
  const waitUntil = async condition => {
    while (!condition()) await delay(2, undefined, { signal: t.signal });
  };
  a = await createDirectClient(path, () => {}, 3, 10);
  a.send('first');
  await waitUntil(() => frames.length);
  b = await createDirectClient(path, data => b.send(data), 3, 10);
  await waitUntil(() => disconnects > 0);
  a.send('stale');
  await delay(80);
  assert.equal(disconnects, 1);
  assert.equal(server.send('current'), true);
  await waitUntil(() => frames.length >= 2);
  assert.deepEqual(frames, ['first', 'current']);
  a.close();
  await delay(15);
  assert.equal(disconnects, 1);
});

test('automatic WebSocket retry releases outstanding work, then serves new calls exactly once', { timeout: 5000 }, async t => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => {
    const ws = global.chatbotClient;
    delete global.chatbotClient;
    ws?.terminate();
    for (const peer of server.clients) peer.terminate();
    server.close();
  });
  const peers = [];
  server.on('connection', ws => peers.push(ws));
  const opened = new EventEmitter();
  const ready = once(opened, 'ready');
  cbpClient(`ws://127.0.0.1:${server.address().port}`, { open: () => opened.emit('ready') });
  await ready;
  const received = once(peers[0], 'message');
  const pending = Array.from({ length: 64 }, (_, i) => (i % 2 ? sendAction : sendAPI)(request()));
  await received;
  peers[0].terminate();
  for (const result of await Promise.all(pending)) assert.equal(result[0].code, ResultCode.Fail);
  empty();
  assert.equal((await sendAPI(request()))[0].code, ResultCode.Fail);
  const reopened = once(opened, 'ready');
  t.mock.timers.tick(reconnectInterval);
  await reopened;
  assert.equal(peers.length, 2);
  peers[1].on('message', frame => {
    const { id } = parse(frame.toString());
    peers[1].send(stringify(createApiResponseEnvelope({ apiId: id }, ok)));
  });
  assert.deepEqual(await sendAPI(request()), ok);
  empty();
});

test('IPC disconnect drains mixed requests even after a previous disconnect and delayed callbacks', async t => {
  const previous = process.env.__ALEMON_IPC;
  const send = process.send;
  const writes = [];
  t.after(() => {
    if (send) process.send = send;
    else delete process.send;
    if (previous === undefined) delete process.env.__ALEMON_IPC;
    else process.env.__ALEMON_IPC = previous;
  });
  process.env.__ALEMON_IPC = '1';
  process.send = (_packet, done) => { writes.push(done); return false; };
  for (let round = 0; round < 2; round++) {
    const calls = Array.from({ length: 40 }, (_, i) => (i % 2 ? sendAction : sendAPI)(request()));
    if (round) for (const done of writes.splice(0, 40)) done(Error('late error'));
    assert.equal(registry.actionRequestResolves.size, 20);
    assert.equal(registry.apiRequestResolves.size, 20);
    process.emit('disconnect');
    empty();
    for (const result of await Promise.all(calls)) assert.equal(result[0].code, ResultCode.Fail);
  }
});

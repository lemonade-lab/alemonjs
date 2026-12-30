import assert from 'node:assert/strict';
import { test, after, afterEach } from 'node:test';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { startRedis } from './redis-server.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getConfig, shutdownLogger, withEventContext } from 'alemonjs';
import {
  getIoRedis,
  getRedisStatus,
  createRedisStore,
  createCacheStore,
  waitForRedis,
  checkRedisHealth,
  closeRedis,
  closeAllInstances,
  manualSave,
  RedisStoreError
} from '@alemonjs/db';

const dir = mkdtempSync(join(tmpdir(), 'redis-db-'));
process.env.CFG_PATH = join(dir, 'config.yaml');
const cfg = getConfig();
const save = (redis, instances = {}) => cfg.saveValue({ db: { redis, instances } });
afterEach(() => closeAllInstances());
after(async () => {
  cfg.dispose();
  await shutdownLogger();
  rmSync(dir, { recursive: true, force: true });
});

// Deterministic fault injection for delayed RESP replies and dropped connections.
async function serve(t, respond) {
  const commands = [],
    sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    let pending = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      pending += chunk;
      while (pending) {
        const parts = pending.split('\r\n');
        const count = Number(parts[0].slice(1));
        if (parts.length < 2 * count + 2) return;
        const args = Array.from({ length: count }, (_, i) => parts[2 + 2 * i]);
        pending = parts.slice(1 + count * 2).join('\r\n');
        args[0] = args[0].toLowerCase();
        commands.push(args);
        if (respond?.(args, socket)) continue;
        if (args[0] === 'info') socket.write('$9\r\nloading:0\r\n');
        else if (args[0] === 'ping') socket.write('+PONG\r\n');
        else if (args[0] === 'quit') socket.end('+OK\r\n');
        else if (args[0] === 'get') socket.write('$-1\r\n');
        else socket.write('+OK\r\n');
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await closeAllInstances();
    for (const s of sockets) s.destroy();
    await new Promise(resolve => server.close(resolve));
  });
  return { commands, sockets, redis: { host: '127.0.0.1', port: server.address().port, connectTimeout: 500, commandTimeout: 300 } };
}

test('validation fails before connecting, explicit options and legacy config still work', async () => {
  for (const option of [
    { commandTimeout: 0 },
    { connectTimeout: -1 },
    { maxRetriesPerRequest: -1 },
    { enableOfflineQueue: 'false' },
    { autoResendUnfulfilledCommands: 1 },
    { persistence: { enabled: 'yes' } },
    { port: 65536 }
  ]) {
    save(option, { cache: { redis: { host: '127.0.0.1', ...option } } });
    assert.throws(() => getIoRedis(), /配置无效/);
    assert.throws(() => getIoRedis('cache'), /配置无效/);
    assert.equal(getRedisStatus(), 'uninitialized');
  }
  cfg.saveValue({ redis: { port: '6399', db: '5', commandTimeout: 500 } });
  const client = getIoRedis({ lazyConnect: true, commandTimeout: 700, port: undefined, db: undefined });
  assert.equal(client.options.commandTimeout, 700);
  assert.equal(client.options.port, 6399);
  assert.equal(client.options.db, 5);
  assert.equal(client.options.maxRetriesPerRequest, 3);
  assert.equal(client.options.autoResendUnfulfilledCommands, false);
  assert.equal(await checkRedisHealth(), false);
  assert.equal(getRedisStatus(), 'wait');
  assert.throws(() => createRedisStore('../invalid'));
  assert.throws(() => createRedisStore({ instance: 'missing', name: 'demo' }));
});

test('scopes all keys, concurrent cold start shares one wait, no server configuration or SAVE by default', async t => {
  const { redis, commands, sockets } = await serve(t);
  save({ ...redis, enableOfflineQueue: false }, { fast: { redis: { ...redis, commandTimeout: 450, maxRetriesPerRequest: 1 } } });
  const store = withEventContext(
    {},
    () => {},
    () => createRedisStore(),
    { appName: '@team/app' }
  );
  const client = getIoRedis();
  const baseline = client.listenerCount('ready');
  const jobs = Array.from({ length: 32 }, (_, i) => store.set('key' + i, 'value', { nx: true, ttl: 15 }));
  assert.ok(client.listenerCount('ready') <= baseline + 1);
  assert.ok((await Promise.all(jobs)).every(Boolean));
  assert.equal(sockets.size, 1);
  assert.equal(client.listenerCount('ready'), baseline);
  assert.equal(store.prefix, 'alemonjs:db:@team/app:');
  assert.deepEqual(
    commands.find(a => a[0] === 'set'),
    ['set', store.prefix + 'key0', 'value', 'EX', '15', 'NX']
  );
  const named = createRedisStore({ instance: 'fast', name: '@team/app' });
  assert.equal((await waitForRedis('fast')).options.commandTimeout, 450);
  assert.equal(await named.get('key0'), null);
  assert.notEqual(named.prefix, store.prefix);
  assert.ok(commands.some(a => a[1] === named.prefix + 'key0'));
  assert.equal(getRedisStatus(), 'ready');
  assert.equal(await checkRedisHealth(), true);
  await closeRedis();
  await assert.rejects(store.get('key'), { code: 'CLOSED' });
  assert.equal(await checkRedisHealth('fast'), true);
  assert.equal(await createRedisStore('fresh').set('a', 'x'), true);
  await closeAllInstances();
  assert.ok(commands.every(([op]) => !['save', 'bgsave', 'config'].includes(op)));
});

test('explicit persistence applies only to selected instance and BGSAVE failures never trigger SAVE', async t => {
  const { redis, commands } = await serve(t, ([op], socket) => {
    if (op === 'bgsave') {
      socket.write('-ERR busy\r\n');
      return true;
    }
  });
  save(redis, { managed: { redis: { ...redis, persistence: { enabled: true, rdb: false, aof: true, aofFsync: 'always', saveOnClose: true } } } });
  await waitForRedis('managed');
  assert.equal(await createCacheStore({ instance: 'managed', name: 'demo' }).get('key'), null);
  for (let i = 0; i < 4; i++) await getIoRedis('managed').ping();
  assert.deepEqual(
    commands.filter(a => a[0] === 'config').map(a => a.slice(2)),
    [
      ['save', ''],
      ['appendonly', 'yes'],
      ['appendfsync', 'always']
    ]
  );
  await assert.rejects(manualSave('managed'), /busy/);
  await closeRedis('managed');
  assert.equal(commands.filter(a => a[0] === 'bgsave').length, 2);
  assert.ok(!commands.some(a => a[0] === 'save'));
});

test('unready clients time out together without enqueueing writes and close cancels outstanding waits', async t => {
  const { redis, commands } = await serve(t, ([op]) => op === 'info');
  save({ ...redis, connectTimeout: 80, commandTimeout: 500 });
  const store = createRedisStore('slow');
  const client = getIoRedis();
  await once(client, 'connect'); // ioredis registers its own ready listener while connecting.
  const before = client.listenerCount('ready');
  const results = await Promise.allSettled(Array.from({ length: 20 }, () => store.set('k', 'v')));
  assert.ok(results.every(r => r.reason instanceof RedisStoreError && r.reason.code === 'READY_TIMEOUT'));
  assert.equal(client.listenerCount('ready'), before);
  const pending = store.get('k');
  const check = assert.rejects(pending, { code: 'CLOSED' });
  await closeRedis();
  await check;
  assert.ok(!commands.some(a => ['get', 'set'].includes(a[0])));
});

test('command timeouts, rejected commands, reconnect and uncertain writes never leak data or replay', { timeout: 5000 }, async t => {
  const { redis, commands } = await serve(t, ([op, key], socket) => {
    if (op === 'set') {
      socket.destroy();
      return true;
    }
    if (op === 'get' && key.endsWith('slow')) {
      setTimeout(() => socket.write('$-1\r\n'), 200);
      return true;
    }
    if (op === 'get') {
      socket.write('-ERR private-test-secret\r\n');
      return true;
    }
  });
  save({ ...redis, commandTimeout: 120 });
  const store = createRedisStore('fault');
  await waitForRedis();
  await assert.rejects(store.get('rejected'), e => e.code === 'COMMAND_FAILED' && !String(e).includes('private-test-secret'));
  await assert.rejects(store.get('slow'), { code: 'COMMAND_TIMEOUT' });
  await assert.rejects(store.set('counter', 'private-test-secret'), { code: 'WRITE_UNCERTAIN' });
  await waitForRedis();
  assert.equal(await checkRedisHealth(), true);
  assert.equal(commands.filter(c => c[0] === 'set').length, 1);
});

test('literal SCAN prefix is escaped, foreign keys filtered and pagination loops refused', async t => {
  const { redis, commands } = await serve(t, ([op], socket) => {
    if (op !== 'scan') return;
    const values = ['alemonjs:db:a:*x', 'alemonjs:db:b:*x', 'alemonjs:db:a:other'];
    socket.write('*2\r\n$1\r\n1\r\n*3\r\n' + values.map(v => '$' + v.length + '\r\n' + v + '\r\n').join(''));
    return true;
  });
  save(redis);
  const store = createRedisStore('a');
  assert.deepEqual(await store.scan({ prefix: '*' }), { keys: ['*x'], cursor: '1' });
  assert.equal(commands.find(c => c[0] === 'scan')[3], store.prefix + '\\**');
  await assert.rejects(store.scan({ cursor: '1' }), { code: 'INVALID_RESPONSE' });
  const count = commands.length;
  for (const call of [
    store.scan({ count: 0 }),
    store.set('a', 'b', { ttl: 0 }),
    store.set('a', 'b', { nx: true, xx: true }),
    store.get(''),
    store.del('a', '')
  ])
    await assert.rejects(call);
  assert.equal(commands.length, count);
});

test(
  'isolated Redis verifies namespaces, raw keyPrefix, concurrent NX, counters, TTL, SCAN and binary values',
  { skip: !process.env.REDIS_SERVER, timeout: 12000 },
  async t => {
    const port = await startRedis(t, dir);
    const redis = { host: '127.0.0.1', port, db: 1, enableOfflineQueue: false };
    save(redis, { cache: { redis }, other: { redis: { ...redis, db: 2 } }, invalid: { redis: { ...redis, db: 999 } }, zero: { redis: { ...redis, db: 0 } } });
    const raw = getIoRedis({ keyPrefix: 'global*:' });
    const a = createRedisStore('a'),
      b = createRedisStore('b');
    const c = createRedisStore({ name: 'a', instance: 'cache' }),
      d = createRedisStore({ name: 'a', instance: 'other' });
    const won = await Promise.all(Array.from({ length: 24 }, (_, i) => a.set('lock', String(i), { nx: true, ttl: 60 })));
    assert.equal(won.filter(Boolean).length, 1);
    assert.equal(await raw.get(a.prefix + 'lock'), String(won.indexOf(true)));
    assert.ok((await a.ttl('lock')) > 0);
    assert.equal(await b.get('lock'), null);
    assert.equal(await c.get('lock'), null);
    assert.equal(await c.set('lock', 'named'), true);
    assert.equal(await d.get('lock'), null);
    assert.equal(await b.set('lock', 'not-present', { xx: true }), false);
    assert.equal(await a.set('lock', 'replace', { xx: true }), true);
    assert.equal(await a.ttl('lock'), -1);
    assert.equal(await a.expire('lock', 60), true);
    const values = await Promise.all(Array.from({ length: 32 }, () => a.incr('views')));
    assert.equal(new Set(values).size, 32);
    assert.equal(await a.get('views'), '32');
    const bytes = Buffer.from([1, 0, 255, 42]);
    await a.set('binary', bytes);
    assert.deepEqual(await a.getBuffer('binary'), bytes);
    await a.set('literal*:[1]', 'yes');
    await a.set('literalX:1', 'no');
    await b.set('literal*:[1]', 'foreign');
    const keys = [];
    for await (const key of a.scanIterator({ prefix: 'literal*:[', count: 1 })) keys.push(key);
    assert.deepEqual([...new Set(keys)], ['literal*:[1]']);
    assert.equal(await a.del('views', 'lock'), 2);
    assert.equal(await a.exists('lock'), false);
    assert.equal(await c.get('lock'), 'named');
    assert.equal(await a.ttl('lock'), -2);
    await raw.select(0);
    await assert.rejects(a.set('wrong', 'no'), { code: 'UNAVAILABLE' });
    await raw.select(1);
    assert.equal(await a.get('views'), null);
    const invalid = createRedisStore({ name: 'a', instance: 'invalid' });
    await assert.rejects(invalid.set('wrong', 'no'), RedisStoreError);
    const zero = await waitForRedis('zero');
    assert.equal(await zero.get(invalid.prefix + 'wrong'), null);
  }
);

test('failed SELECT must not allow commands to run against DB 0', async t => {
  const { redis, commands } = await serve(t, ([op], socket) => {
    if (op === 'select') {
      socket.write('-ERR DB index is out of range\r\n');
      return true;
    }
  });
  save({ ...redis, db: 888 });
  const scoped = createRedisStore('badIndex');
  await Promise.all([assert.rejects(scoped.set('must-not-run', 'x'), RedisStoreError), assert.rejects(getIoRedis().set('raw-must-not-run', 'x'))]);
  assert.ok(commands.some(([op]) => op === 'select'));
  assert.ok(!commands.some(([op]) => op === 'set'));
});

test('desktop Redis form preserves advanced options and rejects invalid indices', async () => {
  const { activate } = await import('@alemonjs/db/desktop');
  let receive, posted;
  const messages = [];
  activate({
    createSidebarWebView: () => ({
      onMessage(fn) {
        receive = fn;
      },
      postMessage(msg) {
        posted = msg;
      }
    }),
    onCommand() {},
    notification(msg) {
      messages.push(msg);
    }
  });
  const advanced = { username: 'test', commandTimeout: 1500, persistence: { enabled: false, saveOnClose: true } };
  cfg.saveValue({ '@alemonjs/db': { redis: { ...advanced, host: 'localhost', db: 4 } } });
  receive({ type: 'redis.init' });
  assert.equal(posted.data.db, 4);
  receive({ type: 'redis.form.save', data: { host: 'localhost', port: '6380', db: '2', password: '' } });
  assert.deepEqual(cfg.value.db.redis, { ...advanced, host: 'localhost', port: 6380, db: 2, password: '' });
  receive({ type: 'redis.form.save', data: { port: 0, db: -1 } });
  assert.match(messages.at(-1), /无效/);
  assert.equal(cfg.value.db.redis.db, 2);
});

test('a queued operation cannot start against a closing or replaced client', async t => {
  const { redis, commands } = await serve(t);
  save(redis);
  const store = createRedisStore('closing');
  await waitForRedis();
  const pending = store.set('must-not-run', 'x');
  const closing = closeRedis();
  await assert.rejects(pending, { code: 'CLOSED' });
  await closing;
  await waitForRedis();
  await assert.rejects(store.set('must-not-run', 'x'), { code: 'CLOSED' });
  assert.ok(!commands.some(([op]) => op === 'set'));
});

test('cache rejects unexpected RESP results and normalizes PTTL at expiry', async t => {
  const replies = [':0', ':1', ':1000', ':1001', ':-1', ':-2', ':-3', '+QUEUED'];
  const { redis } = await serve(t, ([command], socket) => {
    if (command === 'pttl') return socket.write(replies.shift() + '\r\n');
    if (['get', 'eval', 'del'].includes(command)) return socket.write('+QUEUED\r\n');
  });
  save(redis);
  const cache = createCacheStore('fault');
  for (const seconds of [1, 1, 1, 2, -1, -2]) assert.equal(await cache.ttl('k'), seconds);
  for (const call of [() => cache.ttl('k'), () => cache.ttl('k'), () => cache.get('k')]) await assert.rejects(call, { code: 'INVALID_RESPONSE' });
  for (const call of [() => cache.set('k', 1), () => cache.delete('k'), () => cache.increment('k'), () => cache.expire('k', 2)])
    await assert.rejects(call, { code: 'WRITE_UNCERTAIN' });
});

test('managed counter does not replay lost acknowledgements even with raw resend enabled', { timeout: 5000 }, async t => {
  const { redis, commands } = await serve(t, ([op], socket) => {
    if (op === 'eval') {
      socket.destroy();
      return true;
    }
  });
  save({ ...redis, commandTimeout: 180, autoResendUnfulfilledCommands: true });
  const cache = createCacheStore('lost');
  await assert.rejects(cache.increment('n'), { code: 'WRITE_UNCERTAIN' });
  assert.equal(await cache.get('n'), null);
  assert.equal(commands.filter(([op]) => op === 'eval').length, 1);
  assert.equal(getIoRedis().options.autoResendUnfulfilledCommands, true);
});

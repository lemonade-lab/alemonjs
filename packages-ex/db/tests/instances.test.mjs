import assert from 'node:assert/strict';
import { test, after, afterEach } from 'node:test';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { createServer as httpServer } from 'node:http';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getConfig, shutdownLogger, withEventContext } from 'alemonjs';

const dir = mkdtempSync(join(tmpdir(), 'db-instances-'));
process.env.CFG_PATH = join(dir, 'config.yaml');
const config = getConfig();
// Exercise Sequelize construction without requiring an optional native driver in CI.
const cwd = process.cwd();
mkdirSync(join(dir, 'node_modules'));
const require = createRequire(import.meta.url);
let driver;
try {
  driver = require.resolve('sqlite3');
} catch {
  /* optional adapter */
}
writeFileSync(join(dir, 'node_modules', 'sqlite3.js'), driver ? 'module.exports=require(' + JSON.stringify(driver) + ')' : 'module.exports={}');
process.chdir(dir);
const {
  getSequelize,
  getIoRedis,
  closeSequelize,
  closeRedis,
  closeInstance,
  closeAllInstances,
  createFileStore,
  createPersistentBucketStore,
  createTemporaryBucketStore,
  checkRedisHealth,
  manualSave
} = await import('@alemonjs/db');
process.chdir(cwd);

const sql = storage => ({ dialect: 'sqlite', sqlite: { storage: join(dir, storage) } });
const save = (instances, defaults = {}) => config.saveValue({ db: { ...defaults, instances } });
const many = async fn => Promise.all(Array.from({ length: 40 }, () => Promise.resolve().then(fn)));
afterEach(() => closeAllInstances());
after(async () => {
  config.dispose();
  await shutdownLogger();
  rmSync(dir, { recursive: true, force: true });
});

test('concurrent lazy SQL creation reuses a pool by name and keeps the legacy singleton', async () => {
  save({ game: sql('game'), user: sql('user') }, { ...sql('main'), sql: { logPath: dir } });
  const [game, user] = await Promise.all([many(() => getSequelize('game')), many(() => getSequelize('user'))]);
  assert.equal(new Set(game).size, 1);
  assert.equal(new Set(user).size, 1);
  assert.notEqual(game[0], user[0]);
  assert.equal(game[0].options.storage, join(dir, 'game'));
  assert.equal(user[0].options.storage, join(dir, 'user'));
  const main = getSequelize({ dialectModule: {} });
  assert.equal(main, getSequelize());
  assert.equal(main, global.sequelize);
  assert.equal(main.options.storage, join(dir, 'main'));
  save({ game: sql('changed') });
  assert.equal(getSequelize('game'), game[0]);
  await closeSequelize('game');
  assert.equal(getSequelize('game').options.storage, join(dir, 'changed'));
  assert.equal(getSequelize('user'), user[0]);
  assert.equal(getSequelize(), main);
});

if (driver)
  test('SQLite files remain isolated after concurrent writes and pool recreation', async () => {
    save({ left: sql('left.sqlite'), right: sql('right.sqlite') });
    const names = ['left', 'right'];
    await Promise.all(
      names.map(async name => {
        await getSequelize(name).query('CREATE TABLE entries (owner text)');
        await many(() => getSequelize(name).query('INSERT INTO entries VALUES (?)', { replacements: [name] }));
      })
    );
    await closeAllInstances();
    for (const name of names) {
      const [rows] = await getSequelize(name).query('SELECT owner, COUNT(*) AS n FROM entries GROUP BY owner');
      assert.deepEqual(rows, [{ owner: name, n: 40 }]);
    }
  });

test('invalid and absent instances never use defaults or a different dialect; failed creation can retry', () => {
  save(
    {
      bad: { dialect: 'mysql', mysql: {}, ...{ sqlite: { storage: ':memory:' } } },
      badRedis: { redis: { db: -1 } },
      empty: {},
      other: { dialect: 'pgsql', pgsql: { uri: 'mysql://secret@host/db' } }
    },
    { ...sql('main'), redis: { db: 1 }, filesDir: dir }
  );
  for (const key of ['', '  ', '../bad', '__proto__', 'constructor', 'toString', 'missing', 'empty']) {
    assert.throws(() => getSequelize(key));
    assert.throws(() => getIoRedis(key));
    assert.throws(() => createFileStore({ name: 'demo', instance: key }));
  }
  assert.throws(() => getSequelize('bad'), /mysql/);
  assert.throws(
    () => getSequelize('other'),
    error => !error.message.includes('secret')
  );
  assert.throws(() => getIoRedis('badRedis'), /redis/);
  save({ bad: sql('retry') });
  assert.equal(getSequelize('bad').options.storage, join(dir, 'retry'));
});

test('one close per client, blocked recreation while closing and recovery after errors', async () => {
  save({ a: sql('a'), b: sql('b') });
  const a = getSequelize('a'),
    b = getSequelize('b');
  let release,
    calls = 0;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  const close = a.close.bind(a);
  a.close = async () => {
    calls++;
    await gate;
    await close();
  };
  const pending = [closeInstance('a'), closeSequelize('a'), closeInstance('a')];
  await new Promise(resolve => setImmediate(resolve));
  assert.throws(() => getSequelize('a'), /正在关闭/);
  assert.throws(() => getIoRedis('a'), /正在关闭/);
  assert.equal(getSequelize('b'), b);
  release();
  await Promise.all(pending);
  assert.equal(calls, 1);
  const replacement = getSequelize('a');
  assert.notEqual(replacement, a);
  const end = replacement.close.bind(replacement);
  replacement.close = async () => {
    await end();
    throw new Error('close failed');
  };
  const closing = closeAllInstances();
  assert.throws(() => getSequelize('b'), /正在关闭/);
  await assert.rejects(closing, AggregateError);
  assert.notEqual(getSequelize('a'), replacement);
  assert.notEqual(getSequelize('b'), b);
});

test('same filesDir keeps named instances, case variants, plugins and legacy paths separate', async () => {
  const filesDir = join(dir, 'files');
  save({ a: { filesDir }, A: { filesDir } }, { filesDir });
  const stores = [
    createFileStore('demo'),
    createFileStore({ name: 'demo', instance: 'a' }),
    createFileStore({ name: 'demo', instance: 'A' }),
    createFileStore({ name: 'other', instance: 'a' })
  ];
  await Promise.all(stores.map((store, i) => store.writeFile('same', String(i))));
  assert.deepEqual(await Promise.all(stores.map(s => s.readFile('same', 'utf8'))), ['0', '1', '2', '3']);
  const context = withEventContext(
    {},
    () => {},
    () => createFileStore({ instance: 'a' }),
    { appName: 'demo' }
  );
  assert.equal(await context.readFile('same', 'utf8'), '1');
});

test('named S3 instances do not inherit defaults and isolate the same physical bucket', async t => {
  const objects = new Map();
  const server = httpServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method === 'PUT') objects.set(req.url, { body: Buffer.concat(chunks), auth: req.headers.authorization });
    res.end(objects.get(req.url)?.body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const s3 = id => ({
    endpoint: 'http://127.0.0.1:' + server.address().port,
    bucket: 'shared',
    accessKeyId: id,
    secretAccessKey: 'secret',
    publicUrl: 'https://example.com'
  });
  const both = id => ({ s3: { persistent: s3(id), temporary: s3(id) } });
  config.saveValue({
    media: { storage: s3('framework') },
    db: {
      ...both('default'),
      instances: { a: both('first'), b: both('second'), partial: { s3: { persistent: s3('only') } }, disabled: { s3: { temporary: false } }, empty: {} }
    }
  });
  for (const instance of ['partial', 'empty', 'missing', 'disabled']) assert.throws(() => createTemporaryBucketStore({ name: 'demo', instance }));
  assert.throws(() => createPersistentBucketStore({ name: 'demo', instance: 'empty' }));
  const stores = [
    createPersistentBucketStore('demo'),
    createPersistentBucketStore({ instance: 'a', name: 'demo' }),
    createPersistentBucketStore({ instance: 'b', name: 'demo' }),
    createTemporaryBucketStore({ instance: 'a', name: 'demo' })
  ];
  assert.equal(stores[1].source, 'db.instances.a.s3.persistent');
  await Promise.all(stores.map((store, i) => store.put('x', String(i))));
  assert.equal(objects.size, 4);
  assert.deepEqual(await Promise.all(stores.map(s => s.get('x').then(x => x.toString()))), ['0', '1', '2', '3']);
  for (const [i, id] of ['default', 'first', 'second', 'first'].entries())
    assert.ok(objects.get('/shared/' + stores[i].prefix + 'x').auth.includes('Credential=' + id + '/'));
});

// Minimal local RESP server for ioredis connection, SELECT and shutdown behavior.
test('Redis initializes once per name, selects isolated DBs and closes only the target', { timeout: 8000 }, async t => {
  const commands = [],
    sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    let pending = '',
      db = 0;
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
      pending += chunk;
      while (pending) {
        const parts = pending.split('\r\n');
        const count = Number(parts[0].slice(1));
        if (parts.length < 2 * count + 2) return;
        const args = Array.from({ length: count }, (_, i) => parts[2 + 2 * i]);
        pending = parts.slice(1 + count * 2).join('\r\n');
        const op = args[0].toLowerCase();
        if (op === 'select') db = Number(args[1]);
        commands.push([db, op]);
        if (op === 'info') socket.write('$9\r\nloading:0\r\n');
        else if (op === 'ping') socket.write('+PONG\r\n');
        else if (op === 'quit') socket.end('+OK\r\n');
        else socket.write('+OK\r\n');
      }
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await closeAllInstances();
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  const redis = db => ({ host: '127.0.0.1', port: server.address().port, db });
  save({ a: { redis: redis(1), ...sql('a') }, b: { redis: redis(2) } }, { redis: { ...redis(3), persistence: { enabled: false } } });
  const [a, b] = await Promise.all([many(() => getIoRedis('a')), many(() => getIoRedis('b'))]);
  const main = getIoRedis();
  assert.equal(main, getIoRedis({ db: 4 }));
  assert.equal(main, global.ioRedis);
  assert.equal(new Set([...a, ...b, main]).size, 3);
  await Promise.all([a[0], b[0], main].map(c => c.ping()));
  assert.equal(sockets.size, 3);
  assert.equal(await checkRedisHealth('a'), true);
  assert.equal(await checkRedisHealth('missing'), false);
  assert.ok(!commands.some(([, op]) => op === 'config'));
  await manualSave('b');
  assert.ok(commands.some(([db, op]) => db === 2 && op === 'bgsave'));
  const pool = getSequelize('a');
  await Promise.all([closeInstance('a'), closeRedis('a')]);
  assert.equal(await checkRedisHealth('a'), false);
  assert.notEqual(pool, getSequelize('a'));
  assert.equal(await checkRedisHealth('b'), true);
  assert.equal(await checkRedisHealth(), true);
  assert.deepEqual(
    commands.filter(([, op]) => op === 'quit'),
    [[1, 'quit']]
  );
  assert.ok(!commands.some(([, op]) => op === 'save'));
  const next = getIoRedis('a');
  assert.notEqual(next, a[0]);
  await next.ping();
  const ended = once(next, 'end');
  next.disconnect();
  await ended;
  const fresh = getIoRedis('a');
  assert.notEqual(fresh, next);
  await fresh.ping();
  fresh.quit = async () => {
    throw new Error('quit failed');
  };
  await assert.rejects(closeRedis('a'), /quit failed/);
  assert.equal(await checkRedisHealth('a'), false);
  assert.equal(await checkRedisHealth('b'), true);
  const connecting = getIoRedis('a');
  await closeRedis('a');
  assert.notEqual(getIoRedis('a'), connecting);
  await closeAllInstances();
  assert.equal(await checkRedisHealth(), false);
  assert.deepEqual(
    commands.filter(([, op]) => op === 'save'),
    [[3, 'save']]
  );
});

test('legacy package block and primary instance definitions are selected atomically', () => {
  config.saveValue({ '@alemonjs/db': { instances: { old: sql('old'), shadow: sql('legacy') } }, db: { instances: { shadow: { filesDir: dir } } } });
  assert.equal(getSequelize('old').options.storage, join(dir, 'old'));
  assert.throws(() => getSequelize('shadow'), /dialect/);
});

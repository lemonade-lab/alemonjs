import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test, after, afterEach } from 'node:test';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { getConfig, shutdownLogger } from 'alemonjs';
import { createKVStore, createCacheStore, closeInstance, closeAllInstances, closeRedis, getIoRedis } from '@alemonjs/db';
import { startRedis } from './redis-server.mjs';

const dir = mkdtempSync(join(tmpdir(), 'kv-db-'));
process.env.CFG_PATH = join(dir, 'config.yaml');
const cfg = getConfig();
let sqlite = false;
try {
  createRequire(import.meta.url).resolve('sqlite3');
  sqlite = true;
} catch {}
afterEach(() => closeAllInstances());
after(async () => {
  cfg.dispose();
  await shutdownLogger();
  rmSync(dir, { recursive: true, force: true });
});
const named = { instance: 'game', name: 'bot' };
const race = (n, call) => Promise.all(Array.from({ length: n }, (_, i) => call(i)));

test('invalid config and missing named backend never inherit default storage', () => {
  for (const kv of [false, { driver: 'other' }, { ttl: null }, { ttl: 0 }, { storage: '' }]) {
    cfg.saveValue({ db: { kv } });
    assert.throws(() => createKVStore('bot'));
  }
  cfg.saveValue({ db: { sqlite: { storage: ':memory:' }, redis: { port: 6379 }, instances: { game: {} } } });
  assert.throws(() => createKVStore(named));
  assert.throws(() => createCacheStore(named));
  assert.throws(() => createKVStore({ ...named, instance: 'other' }));
});

test('SQLite failed open is retryable and never redirected', { skip: !sqlite }, async () => {
  const file = join(dir, 'blocked');
  writeFileSync(file, 'secret');
  cfg.saveValue({ db: { kv: { storage: join(file, 'test.sqlite') } } });
  const kv = createKVStore('bot');
  await assert.rejects(kv.set('x', 1), { code: 'STORAGE_ERROR' });
  rmSync(file);
  assert.equal(await kv.get('x'), null);
  await kv.set('x', 2);
  assert.equal(await kv.get('x'), 2);
});

for (const driver of ['sqlite', 'redis']) {
  test(
    driver + ' isolation, atomic writes, expiry, callback conflicts and lifecycle',
    { skip: driver === 'sqlite' ? !sqlite : !process.env.REDIS_SERVER, timeout: 20000 },
    async t => {
      const backend =
        driver === 'redis'
          ? { redis: { host: '127.0.0.1', port: await startRedis(t, dir), enableOfflineQueue: false } }
          : { sqlite: { storage: join(dir, 'shared.sqlite') } };
      const config = { ...backend, kv: { driver }, cache: { driver, ttl: 20 } };
      cfg.saveValue({ db: { ...config, instances: { game: config } } });
      if (driver === 'redis') getIoRedis({ keyPrefix: 'test:' });
      const kv = createKVStore('bot'),
        cache = createCacheStore('bot'),
        game = createKVStore(named),
        other = createKVStore('other'),
        again = createKVStore('bot');
      const stores = [kv, cache, game, other, createCacheStore(named)];
      await Promise.all(stores.map((store, i) => store.set('x', i)));
      assert.deepEqual(await Promise.all(stores.map(s => s.get('x'))), [0, 1, 2, 3, 4]);
      assert.equal(await kv.ttl('x'), -1);
      assert.ok((await cache.ttl('x')) >= 18);
      assert.equal(await kv.ttl('missing'), -2);
      assert.equal(await kv.expire('missing', 1), false);
      assert.equal(await kv.set('missing', 1, { xx: true }), false);
      assert.equal(await kv.set('null', null), true);
      assert.equal(await kv.has('null'), true);
      assert.equal(await kv.setIfAbsent('null', 5), false);
      assert.equal(await kv.delete('null'), true);
      assert.equal(await kv.delete('null'), false);
      const winner = await race(32, i => (i % 2 ? kv : again).setIfAbsent('claim', { i }));
      assert.equal(winner.filter(Boolean).length, 1);
      assert.deepEqual(await kv.get('claim'), { i: winner.indexOf(true) });
      const { version } = await kv.getWithVersion('claim');
      assert.equal((await race(24, i => kv.set('claim', i, { ifMatch: version }))).filter(Boolean).length, 1);
      assert.equal(await kv.set('claim', 0, { ifNoneMatch: '*' }), false);
      assert.equal(await kv.set('claim', 0, { xx: true }), true);
      const before = await kv.getWithVersion('claim');
      await kv.expire('claim', 40);
      assert.equal(await kv.set('claim', 5, { ifMatch: before.version }), false);
      assert.equal(await kv.set('claim', 0), true);
      assert.equal(await kv.ttl('claim'), -1);
      const counts = await race(48, i => (i % 2 ? kv : again).increment('count', { ttl: 30 }));
      assert.equal(new Set(counts).size, 48);
      assert.equal(await kv.increment('count', -48, { ttl: 1 }), 0);
      assert.ok((await kv.ttl('count')) > 20);
      await kv.set('big', Number.MAX_SAFE_INTEGER);
      await assert.rejects(kv.increment('big'), { code: 'INVALID_COUNTER' });
      assert.equal(await kv.increment('big', -1), Number.MAX_SAFE_INTEGER - 1);
      await kv.set('string', '42');
      await assert.rejects(kv.increment('string'), { code: 'INVALID_COUNTER' });
      assert.equal(await kv.get('string'), '42');
      for (const value of [NaN, 1n, undefined, { x: Infinity }]) await assert.rejects(kv.set('x', value), { code: 'INVALID_DATA' });
      for (const options of [
        { ttl: -1 },
        { ttl: 1.2 },
        { ttl: 0 },
        { ttl: null },
        { ttl: 2147483648 },
        { nx: true, xx: true },
        { ifMatch: undefined },
        { xx: 'yes' },
        { ifNoneMatch: 'no' }
      ])
        await assert.rejects(kv.set('x', 99, options));
      await assert.rejects(kv.increment('x', 1.1));
      await assert.rejects(kv.get('bad\0key'));
      assert.equal(await kv.get('x'), 0);
      await race(12, i =>
        (i % 2 ? again : kv).update('update', async v => {
          await wait(1);
          return (v ?? 0) + 1;
        })
      );
      assert.equal(await kv.get('update'), 12);
      await assert.rejects(
        kv.update('update', () => {
          throw Error('abort');
        }),
        /abort/
      );
      await assert.rejects(
        kv.update('update', () => again.update('update', () => 3)),
        { code: 'REENTRANT_UPDATE' }
      );
      await assert.rejects(
        kv.update('update', async v => {
          await again.delete('update');
          await again.set('update', v);
          return 99;
        }),
        { code: 'VERSION_CONFLICT' }
      );
      assert.equal(await kv.update('update', v => v + 1), 13);
      const invalid = [
        new Map([['k', 1]]),
        new Set([1]),
        new Date(),
        Promise.resolve(1),
        Buffer.from('x'),
        new Array(2),
        {
          toJSON() {
            return 1;
          }
        },
        { [Symbol('s')]: 1 }
      ];
      const cyclic = {};
      cyclic.self = cyclic;
      await kv.set('strict', { safe: true }, { ttl: 60 });
      const original = await kv.getWithVersion('strict');
      for (const data of [...invalid, cyclic]) {
        await assert.rejects(kv.set('strict', { nested: [data] }), { code: 'INVALID_DATA' });
        await assert.rejects(
          kv.update('strict', () => ({ data })),
          { code: 'INVALID_DATA' }
        );
      }
      assert.deepEqual(await kv.getWithVersion('strict'), original);
      assert.ok((await kv.ttl('strict')) > 50);
      const shared = { ok: true };
      const safe = JSON.parse('{"__proto__":1}');
      await kv.set('valid', [shared, shared, safe]);
      assert.deepEqual(await kv.get('valid'), [shared, shared, safe]);
      await kv.set('min', Number.MIN_SAFE_INTEGER);
      await assert.rejects(kv.increment('min', -1), { code: 'INVALID_COUNTER' });
      assert.equal(await kv.get('min'), Number.MIN_SAFE_INTEGER);
      await cache.set('short', true, { ttl: 1 });
      await cache.update('short', () => false);
      await kv.increment('window', { ttl: 1 });
      await kv.increment('window', { ttl: 100 });
      await kv.set('stale', 1, { ttl: 1 });
      const stale = await kv.getWithVersion('stale');
      await assert.rejects(
        kv.update('stale', async () => {
          await wait(1100);
          return 99;
        }),
        { code: 'VERSION_CONFLICT' }
      );
      assert.equal(await kv.set('stale', 5, { ifMatch: stale.version }), false);
      assert.equal((await race(12, i => kv.setIfAbsent('stale', i))).filter(Boolean).length, 1);
      assert.equal(await kv.set('stale', 9, { ifMatch: stale.version }), false);
      assert.equal(await cache.has('short'), false);
      assert.equal(await kv.ttl('window'), -2);
      assert.equal(await kv.increment('window'), 1);
      assert.equal(await cache.set('short', 0, { nx: true }), true);
      if (driver === 'redis') {
        const raw = getIoRedis();
        await raw.set('alemonjs:kv:bot:corrupt', 'v'.repeat(36) + ':{secret');
        await assert.rejects(kv.get('corrupt'), { code: 'INVALID_DATA' });
        await raw.hset('alemonjs:kv:bot:wrong', 'field', 'other');
        await raw.acl('SETUSER', 'default', '-expire', '-persist');
        await cache.set('restricted', 1);
        assert.ok((await cache.ttl('restricted')) > 0);
        await raw.acl('SETUSER', 'default', '-set');
        await assert.rejects(cache.increment('restricted'), { code: 'COMMAND_FAILED' });
        assert.equal(await cache.get('restricted'), 1);
        await raw.acl('SETUSER', 'default', '+set', '+expire', '+persist');
        await assert.rejects(kv.increment('wrong'), { code: 'COMMAND_FAILED' });
      }
      let started, release;
      const ready = new Promise(resolve => {
        started = resolve;
      });
      const gate = new Promise(resolve => {
        release = resolve;
      });
      const pending = game.update('x', async () => {
        started();
        await gate;
        return 9;
      });
      await ready;
      let invoked = false;
      const queued = Array.from({ length: 16 }, () =>
        assert.rejects(
          game.update('x', () => {
            invoked = true;
            return -1;
          }),
          { code: 'CLOSED' }
        )
      );
      await closeInstance('game');
      try {
        await Promise.all(queued);
        assert.equal(invoked, false);
        await assert.rejects(
          game.update('x', () => -1),
          { code: 'CLOSED' }
        );
        assert.equal(await createKVStore(named).update('x', v => v), 2);
      } finally {
        release();
        await assert.rejects(pending, { code: 'CLOSED' });
      }
      await assert.rejects(game.get('x'), { code: 'CLOSED' });
      assert.equal(await createKVStore(named).get('x'), 2);
      assert.equal(await kv.get('x'), 0);
    }
  );
}

test('separate SQLite processes compete for one key and close drains accepted writes', { skip: !sqlite, timeout: 20000 }, async () => {
  const storage = join(dir, 'cross.sqlite');
  cfg.saveValue({ '@alemonjs/db': { kv: { storage } } });
  const kv = createKVStore('cross');
  const program = `
 import {getConfig,shutdownLogger} from 'alemonjs';
 import {createKVStore,closeAllInstances} from '@alemonjs/db';
 const cfg=getConfig();
 cfg.saveValue({db:{kv:{storage:process.env.DB_TEST_STORAGE}}});
 const kv=createKVStore('cross');
 try{
 if(await kv.setIfAbsent('lock',process.pid))await kv.increment('wins');
 for(let i=0;i<32;i++)await kv.increment('counter');
 }finally{await closeAllInstances();cfg.dispose();await shutdownLogger();}
 `;
  await race(3, i =>
    promisify(execFile)(process.execPath, ['--input-type=module', '-e', program], {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      env: { ...process.env, DB_TEST_STORAGE: storage, CFG_PATH: join(dir, 'child' + i + '.yaml') },
      timeout: 15000
    })
  );
  assert.equal(await kv.get('wins'), 1);
  assert.equal(await kv.get('counter'), 96);
  const pending = race(12, () => kv.increment('counter'));
  const closing = closeInstance();
  assert.throws(() => createKVStore('cross'));
  await Promise.all([pending, closing]);
  await assert.rejects(kv.increment('counter'), { code: 'CLOSED' });
  assert.equal(await createKVStore('cross').get('counter'), 108);
});

test('mixed legacy sections, strict instance isolation and lifetime settings', { skip: !sqlite }, async () => {
  const storage = join(dir, 'legacy.sqlite');
  const legacy = { cache: { driver: 'sqlite', ttl: 7 }, kv: { ttl: 17 }, sqlite: { storage } };
  const save = db => cfg.saveValue({ db, '@alemonjs/db': legacy });
  save({ instances: { game: {} } });
  const cache = createCacheStore('mixed'),
    kv = createKVStore('mixed');
  await cache.set('x', 1);
  await kv.set('x', 2);
  assert.equal(await cache.ttl('x'), 7);
  assert.equal(await kv.ttl('x'), 17);
  assert.throws(() => createCacheStore(named));
  assert.throws(() => createKVStore(named));
  save({ cache: false });
  assert.throws(() => createCacheStore('mixed'), /配置无效/);
  save({ cache: { driver: 'redis' } });
  assert.throws(() => createCacheStore('mixed'), /关闭实例/);
  save({ cache: { driver: 'sqlite', ttl: 8 } });
  assert.throws(() => createCacheStore('other'), /关闭实例/);
  save({ cache: { driver: 'sqlite', ttl: 7, storage: join(dir, 'other.sqlite') } });
  assert.throws(() => createCacheStore('mixed'), /关闭实例/);
  assert.equal(await cache.get('x'), 1);
  await closeInstance();
  save({ cache: { driver: 'sqlite', ttl: 8 } });
  const next = createCacheStore('mixed');
  assert.equal(await next.get('x'), 1);
  await next.set('new', 3);
  assert.equal(await next.ttl('new'), 8);
});

test('managed Redis ignores raw SELECT and MULTI and shares one connection per instance', { skip: !process.env.REDIS_SERVER, timeout: 12000 }, async t => {
  const redis = { host: '127.0.0.1', port: await startRedis(t, dir), db: 1 };
  const config = { redis, kv: { driver: 'redis' } };
  cfg.saveValue({ db: config });
  const raw = getIoRedis({ keyPrefix: 'p:' });
  const cache = createCacheStore('iso');
  const kv = createKVStore('iso');
  await race(16, () => createKVStore('iso').increment('count'));
  await cache.set('k', 5);
  assert.equal((await raw.client('LIST')).trim().split('\n').length, 2);
  await raw.call('SELECT', '2');
  assert.equal(await cache.increment('k'), 6);
  assert.equal(await raw.get('alemonjs:cache:iso:k'), null);
  await raw.call('SELECT', '1');
  assert.match(await raw.get('alemonjs:cache:iso:k'), /:6$/);
  await raw.call('MULTI');
  try {
    assert.ok((await cache.ttl('k')) > 0);
    assert.equal(await cache.delete('k'), true);
    assert.equal(await kv.increment('count'), 17);
  } finally {
    assert.deepEqual(await raw.call('EXEC'), []);
  }
  assert.equal(await cache.has('k'), false);
  cfg.saveValue({ db: { ...config, redis: { ...redis, db: 2 } } });
  assert.throws(() => createKVStore('iso'), /关闭实例/);
  assert.equal(await kv.get('count'), 17);
  await closeRedis();
  await assert.rejects(cache.get('k'), { code: 'CLOSED' });
  const next = createKVStore('iso');
  assert.equal(await next.get('count'), null);
  cfg.saveValue({ db: { kv: { driver: 'sqlite', storage: ':memory:' } } });
  assert.throws(() => createKVStore('iso'), /关闭实例/);
});

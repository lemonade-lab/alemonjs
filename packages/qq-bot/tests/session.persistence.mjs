import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { FileSessionStore, SessionWriter } from '../lib/sdk/session.js';

const snapshot = sequence => ({ botId: 'bot', sessionId: 'session', sequence });
const denied = code => Object.assign(new Error('rename denied'), { code });
const settle = () => new Promise(resolve => setImmediate(resolve));

test('transient and persistent Windows rename errors preserve a complete snapshot', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'qq-session-'));
  const store = new FileSessionStore(root);
  const original = fs.rename;
  t.after(async () => {
    fs.rename = original;
    syncBuiltinESMExports();
    await fs.rm(root, { recursive: true, force: true });
  });

  await store.save(snapshot(1));
  let attempts = 0;
  fs.rename = async (...args) => {
    attempts++;
    if (attempts <= 3) throw denied(['EPERM', 'EACCES', 'EBUSY'][attempts - 1]);
    return original(...args);
  };
  syncBuiltinESMExports();
  await store.save(snapshot(2));
  assert.equal(attempts, 4);
  assert.deepEqual(await store.load('bot'), snapshot(2));

  attempts = 0;
  fs.rename = async () => {
    attempts++;
    throw denied('EPERM');
  };
  syncBuiltinESMExports();
  await assert.rejects(store.save(snapshot(3)), { code: 'EPERM' });
  assert.equal(attempts, 6);
  assert.deepEqual(await store.load('bot'), snapshot(2));
  assert.deepEqual(await fs.readdir(root), ['bot.json']);
});

test('READY persists immediately, bursts coalesce and shutdown flushes the latest progress', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const writes = [];
  const writer = new SessionWriter({ save: async value => writes.push(value.sequence) });
  writer.save(snapshot(1), true);
  await settle();
  for (let i = 2; i <= 100; i++) writer.save(snapshot(i));
  t.mock.timers.tick(999);
  assert.deepEqual(writes, [1]);
  t.mock.timers.tick(1);
  await settle();
  assert.deepEqual(writes, [1, 100]);
  writer.save(snapshot(100));
  await writer.flush();
  assert.deepEqual(writes, [1, 100]);
  writer.save(snapshot(101));
  await writer.flush();
  assert.deepEqual(writes, [1, 100, 101]);
});

test('backoff retains newest progress, limits warnings and cancels stale retries on clear', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const warn = t.mock.method(console, 'warn', () => {});
  let blocked = true;
  const writes = [];
  const writer = new SessionWriter({
    save: async value => {
      writes.push(value.sequence);
      if (blocked) throw denied('EPERM');
    },
    clear: async () => writes.push('clear')
  });
  writer.save(snapshot(1), true);
  await settle();
  writer.save(snapshot(2));
  t.mock.timers.tick(29_999);
  assert.deepEqual(writes, [1]);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(warn.mock.callCount(), 1);
  blocked = false;
  writer.save(snapshot(3));
  t.mock.timers.tick(30_000);
  await settle();
  assert.deepEqual(writes, [1, 2, 3]);
  blocked = true;
  writer.save(snapshot(4), true);
  writer.clear('bot');
  await settle();
  t.mock.timers.tick(60_000);
  await settle();
  assert.deepEqual(writes, [1, 2, 3, 4, 'clear']);
});

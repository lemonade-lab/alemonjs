import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releaseUpdates, updatesFor } from '../lib/db/kv/queue.js';

test('updates run independently across keys and preserve FIFO after rejection', async () => {
  const client = {};
  const schedule = updatesFor(client);
  const gate = Promise.withResolvers();
  const order = [];
  const first = schedule('a', () => gate.promise);
  const failed = assert.rejects(schedule('a', async () => {
    order.push(1);
    throw new Error('failed');
  }), /failed/);
  const next = schedule('a', async () => order.push(2));
  await schedule('b', async () => order.push(0));
  assert.deepEqual(order, [0]);
  gate.resolve();
  await Promise.all([first, failed, next]);
  assert.deepEqual(order, [0, 1, 2]);
  releaseUpdates(client);
});

test('closing rejects every waiter without waiting for the active task', async () => {
  const client = {};
  const schedule = updatesFor(client);
  const gate = Promise.withResolvers();
  const first = schedule('a', () => gate.promise);
  const queued = Array.from({ length: 16 }, () => assert.rejects(schedule('a', assert.fail), { code: 'CLOSED' }));
  releaseUpdates(client);
  await Promise.all(queued);
  await assert.rejects(schedule('a', assert.fail), { code: 'CLOSED' });
  assert.equal(await updatesFor(client)('a', async () => 42), 42);
  gate.resolve();
  await first;
  releaseUpdates(client);
});

test('closing between wakeup and execution cannot start a stale callback', async () => {
  const client = {};
  const schedule = updatesFor(client);
  const gate = Promise.withResolvers();
  const active = schedule('key', () => gate.promise);
  const waiting = assert.rejects(schedule('key', assert.fail), { code: 'CLOSED' });
  gate.resolve();
  queueMicrotask(() => releaseUpdates(client));
  await Promise.all([active, waiting]);
});

test('a burst drains in order after synchronous throws and asynchronous failures', async () => {
  const client = {};
  const schedule = updatesFor(client);
  const order = [];
  const tasks = Array.from({ length: 2048 }, (_, i) => schedule('key', () => {
    order.push(i);
    if (i % 11 === 0) throw new Error('sync');
    if (i % 13 === 0) return Promise.reject(new Error('async'));
    return Promise.resolve(i);
  }));
  const results = await Promise.allSettled(tasks);
  assert.deepEqual(order, tasks.map((_, i) => i));
  results.forEach((result, i) => {
    if (i % 11 === 0 || i % 13 === 0) assert.equal(result.reason.message, i % 11 === 0 ? 'sync' : 'async');
    else assert.equal(result.value, i);
  });
  releaseUpdates(client);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { delivery, deliveryWindow } from '../lib/application/runtime/console/traffic.js';

test('delivery statistics match the bounded 60 second window across bursts and clock changes', t => {
  let now = 100000;
  t.mock.method(Date, 'now', () => now);
  const history = [];
  const send = failed => {
    delivery(failed);
    history.push({ time: now, failed });
    if (history.length > 2048) history.shift();
  };
  const check = () => {
    const visible = history.filter(s => s.time > now - 60000);
    const expected = { pending: 0, total: visible.length, failed: visible.filter(s => s.failed).length };
    assert.deepEqual(deliveryWindow(), expected);
    assert.deepEqual(deliveryWindow(), expected);
  };
  check();
  send(true);
  now += 59999;
  send(false);
  check();
  now++;
  check();
  now -= 100;
  check();
  send(true);
  now += 60000;
  check();
  for (let i = 0; i < 12000; i++) {
    now += i % 3119 === 0 ? -83000 : 42;
    send(i % 3 === 0);
    if (i % 17 === 0) check();
  }
  for (let i = 0; i < 4096; i++) send(i < 2048);
  check();
  now += 60000;
  check();
  now -= 60000;
  check();
});

test('interleaved completions keep exactly the last 2048 records including when timestamps go backwards', async t => {
  let now = 10000000;
  t.mock.method(Date, 'now', () => now);
  const history = [];
  await Promise.all(Array.from({ length: 64 }, async (_, worker) => {
    for (let i = 0; i < 96; i++) {
      await Promise.resolve();
      now += i === 73 && worker === 31 ? -90000 : 44;
      const failed = (worker + i) % 5 === 0;
      delivery(failed);
      history.push({ time: now, failed });
      if (history.length < 2048 || worker % 17 !== 0) continue;
      const active = history.slice(-2048).filter(item => item.time > now - 60000);
      assert.deepEqual(deliveryWindow(), { pending: 0, total: active.length, failed: active.filter(item => item.failed).length });
    }
  }));
});

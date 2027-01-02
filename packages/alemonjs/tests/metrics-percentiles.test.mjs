import assert from 'node:assert/strict';
import test from 'node:test';
import { countMessage, metrics } from '../lib/application/runtime/console/metrics.js';

test('metrics matches nearest-rank sorting without rearranging reservoir samples', t => {
  let clock = 60000;
  t.mock.method(Date, 'now', () => clock);
  const check = values => {
    const sorted = values.slice().sort((a, b) => a - b);
    const snapshot = metrics();
    for (const p of [95, 99]) {
      assert.equal(snapshot['p' + p], sorted[Math.ceil(sorted.length * (p / 100)) - 1] ?? 0);
    }
  };
  for (const size of [0, 1, 20, 32, 33, 99, 100, 101, 600, 601, 602, 4096]) {
    clock += 60000;
    const values = Array.from({ length: size }, (_, i) => ((i * 37) % 83) / 3);
    for (const n of values) countMessage(n, false);
    check(values);
    check(values);
  }
  clock += 60000;
  const values = Array.from({ length: 4096 }, (_, i) => 4096 - i);
  for (const n of values) countMessage(n, false);
  check(values);
  t.mock.method(Math, 'random', () => 0);
  values[0] = 0;
  countMessage(0, true);
  check(values);
  assert.equal(metrics().received, 4097);
  assert.equal(metrics().errors, 1);
  clock += 60000;
  check([]);
});

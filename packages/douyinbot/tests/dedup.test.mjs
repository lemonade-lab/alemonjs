import assert from 'node:assert/strict';
import test from 'node:test';
import { createWebhookDeduplicator } from '../lib/dedup.js';

test('duplicates renew the inclusive window, expired keys work before timer delivery', t => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const seen = createWebhookDeduplicator();
  t.after(seen.clear);
  assert.equal(seen.check('old'), false);
  assert.equal(seen.check('active'), false);
  now += 600_000;
  assert.equal(seen.check('active'), true);
  now++;
  assert.equal(seen.check('old'), false);
  assert.equal(seen.check('active'), true);
  now += 600_001;
  assert.equal(seen.check('active'), false);
});

test('parallel retries are isolated per instance, IDs are optional and cleanup resets state', async t => {
  const a = createWebhookDeduplicator();
  const b = createWebhookDeduplicator();
  t.after(a.clear);
  t.after(b.clear);
  assert.equal(a.check(''), false);
  assert.equal(a.check(''), false);
  const burst = await Promise.all(Array.from({ length: 128 }, async () => a.check('same')));
  assert.equal(burst.filter(Boolean).length, 127);
  assert.equal(b.check('same'), false);
  a.clear();
  assert.equal(a.check('same'), false);
  assert.equal(b.check('same'), true);
});

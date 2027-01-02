import assert from 'node:assert/strict';
import test from 'node:test';
import { createRateLimiter, Router, shutdownLogger } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
import { TimedMap } from '../lib/application/time-index.js';

test.after(() => shutdownLogger());

test('expiry order is independent of FIFO eviction, survives refresh, clock reversal and clear', () => {
  const map = new TimedMap(time => time);
  map.set('a', 1).set('b', 2).set('c', 3);
  map.set('a', 12);
  map.set('d', 1);
  assert.equal(map.keys().next().value, 'a');
  assert.equal(map.expire(t => t < 4, 2), false);
  assert.deepEqual([...map.keys()], ['a', 'c']);
  map.delete('c');
  map.set('c', 20);
  assert.equal(map.expire(t => t < 12), true);
  assert.equal(map.size, 2);
  map.clear();
  for (let i = 0; i < 10000; i++) map.set(i, 30);
  let checks = 0;
  for (let i = 0; i < 200; i++) map.expire(t => { checks++; return t < 30; });
  assert.equal(checks, 200);
  assert.equal(map.size, 10000);
});

test('duplicate refresh extends the window, exact boundary passes and test runtimes remain isolated', async t => {
  const make = async () => {
    const app = createTestApp({ config: { processor: { repeated_event_time: 100, repeated_user_time: 0 } } });
    t.after(() => app.dispose());
    const seen = [];
    const router = Router.create({ events: ['message.create'] });
    router.res({}, () => (event, next) => { seen.push(event.MessageId); next(); });
    await app.mount({ responseRouter: router.define }, {}, 'windows');
    const send = async ms => {
      await app.clock.advance(ms);
      await app.dispatch(app.events.groupMessage({ groupId: 'g' }, { MessageId: 'id' }));
    };
    return { seen, send };
  };
  const a = await make();
  const b = await make();
  await Promise.all([a.send(0), b.send(0)]);
  await a.send(99);
  await a.send(99);
  assert.deepEqual(a.seen, ['id']);
  assert.deepEqual(b.seen, ['id']);
  await a.send(100);
  assert.deepEqual(a.seen, ['id', 'id']);
});

test('large sliding windows retain partial expiry, exact retry time and atomic capacity', () => {
  let now = 0;
  const event = { Platform: 'test', BotId: 'bot', UserId: 'u', IsPrivate: true };
  const cap = 50000;
  const limiter = createRateLimiter({ global: { max: cap, windowMs: cap } }, () => now);
  for (; now < cap; now++) assert.ok(limiter.check(event).allowed);
  for (; now < cap + 1000; now++) {
    assert.ok(limiter.check(event).allowed);
    assert.deepEqual(limiter.check(event), { allowed: false, tier: 'global', retryAfterMs: 1 });
  }
  now += cap;
  assert.ok(limiter.check(event).allowed);
  limiter.clear();
  const tiers = createRateLimiter({
    maxBuckets: 3, sender: { max: 2, windowMs: 10 }, global: { max: 4, windowMs: 100 }
  }, () => now);
  const send = UserId => tiers.check({ ...event, UserId });
  assert.ok(send('a').allowed);
  assert.ok(send('b').allowed);
  now += 5;
  assert.ok(send('a').allowed);
  assert.equal(send('c').allowed, false);
  now += 5;
  assert.ok(send('c').allowed);
  assert.equal(send('a').tier, 'global');
  tiers.clear();
  assert.ok(send('a').allowed);
});

test('clock rollback under capacity pressure preserves active buckets and exact retry boundaries', () => {
  let now = 100;
  const limiter = createRateLimiter({
    maxBuckets: 3, sender: { max: 1, windowMs: 20 }, global: { max: 3, windowMs: 200 }
  }, () => now);
  const check = UserId => limiter.check({ Platform: 'test', BotId: 'bot', UserId, IsPrivate: true });
  assert.ok(check('a').allowed);
  now = 80;
  assert.ok(check('b').allowed);
  now = 99;
  assert.deepEqual(check('c'), { allowed: false, tier: 'sender', retryAfterMs: 20 });
  assert.deepEqual(check('b'), { allowed: false, tier: 'sender', retryAfterMs: 1 });
  now = 100;
  assert.deepEqual(check('a'), { allowed: false, tier: 'sender', retryAfterMs: 20 });
  assert.ok(check('c').allowed);
  assert.deepEqual(check('b'), { allowed: false, tier: 'global', retryAfterMs: 200 });
  now = 300;
  assert.ok(check('b').allowed);
});

import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';

test('overlap client rejects stale, mixed and replayed requests and malformed unavailability', { timeout: 15000 }, async t => {
  let replies;
  const server = createServer((req, res) => {
    const [status, body] = replies.shift();
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = fork(new URL('./api-router.client.mjs', import.meta.url), [], { serialization: 'advanced', execArgv: [] });
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.connected) child.disconnect();
    await exit;
    await new Promise(resolve => server.close(resolve));
  });
  const send = async (list, control = false) => {
    replies = list;
    const message = once(child, 'message');
    child.send({
      url: 'http://127.0.0.1:' + server.address().port,
      n: list.length,
      parallel: 1,
      v: 3,
      overlap: true,
      control,
      followParallel: control ? 1 : 0
    });
    return (await message)[0];
  };
  const busy = [503, '{"code":503}'];
  const fresh = [200, '3-3'];
  const result = await send([busy, busy, fresh, fresh]);
  assert.deepEqual(result.statuses, { current: 2, unavailable: 2 });
  assert.deepEqual([...result.successes], [0, 0, 1, 1]);
  assert.equal(result.first, 2);
  assert.ok(Number.isFinite(result.firstAt));
  const baseline = await send([fresh, fresh, fresh], true);
  assert.deepEqual(baseline.statuses, { current: 3, unavailable: 0 });
  assert.equal(baseline.first, 1);
  assert.ok((await send([fresh, busy], true)).error);
  assert.ok((await send([[200, '2-2'], fresh], true)).error);
  const unavailable = await send([busy, busy]);
  assert.equal(unavailable.first, -1);
  assert.equal(unavailable.firstAt, undefined);
  for (const list of [[fresh], [busy, [200, '2-2']], [busy, [200, '2-3']], [[503, '{}']], [[503, 'broken']], [[404, '']]]) {
    assert.ok((await send(list)).error);
  }
});

test('paced load includes client backlog without double counting it in transport time', { timeout: 15000 }, async t => {
  let count = 0;
  const server = createServer((req, res) => {
    res.setHeader('x-soak-entered', String(performance.timeOrigin + performance.now()));
    if (++count === 1) setTimeout(() => res.end('1-1'), 80);
    else res.end('1-1');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = fork(new URL('./api-router.client.mjs', import.meta.url), [], { serialization: 'advanced', execArgv: [] });
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.connected) child.disconnect();
    await exit;
    await new Promise(resolve => server.close(resolve));
  });
  const message = once(child, 'message');
  child.send({ url: 'http://127.0.0.1:' + server.address().port, n: 4, parallel: 1, v: 1, rate: 100, queue: true });
  const [result] = await message;
  assert.equal(result.error, undefined);
  assert.equal(count, 4);
  assert.ok(result.phases.pending[1] >= 50);
  assert.ok(result.batchMs >= result.times[3] + 29.99);
  for (const [index, elapsed] of result.times.entries()) {
    const sum = Object.values(result.phases).reduce((total, phase) => total + phase[index], 0);
    assert.ok(Math.abs(sum - elapsed) < 0.001);
  }
});

test('post-reload concurrency varies without changing or overlapping the old wave', { timeout: 15000 }, async t => {
  let pending, seen, peak, early, finished;
  const server = createServer((req, res) => {
    if (++seen <= 2) {
      setTimeout(
        () => {
          finished++;
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end('{"code":503}');
        },
        seen === 1 ? 1 : 80
      );
      return;
    }
    if (finished !== 2) early = true;
    peak = Math.max(peak, ++pending);
    setTimeout(() => {
      pending--;
      res.end('4-4');
    }, 30);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const child = fork(new URL('./api-router.client.mjs', import.meta.url), [], { serialization: 'advanced', execArgv: [] });
  const exit = once(child, 'exit');
  t.after(async () => {
    if (child.connected) child.disconnect();
    await exit;
    await new Promise(resolve => server.close(resolve));
  });
  for (const [followParallel, resetClock] of [
    [1, false],
    [4, false],
    [1, true]
  ]) {
    pending = seen = peak = finished = 0;
    early = false;
    const message = once(child, 'message');
    child.send({ url: 'http://127.0.0.1:' + server.address().port, n: 10, parallel: 2, v: 4, overlap: true, followParallel, resetClock, rate: 1000 });
    const [result] = await message;
    assert.equal(result.error, undefined);
    assert.equal(early, false);
    assert.equal(peak, followParallel);
    assert.deepEqual(result.statuses, { current: 8, unavailable: 2 });
    assert.ok(result.batchMs - result.followMs >= 60);
    if (resetClock) {
      for (let j = 2; j < 10; j++) assert.ok(result.times[j] + j - 1 <= result.followMs + 0.01);
    } else {
      assert.ok(result.times[2] >= 70);
    }
  }
});

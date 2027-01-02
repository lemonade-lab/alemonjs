import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import test from 'node:test';
import { beginHandover, bufferMessage, handovers } from '../lib/application/runtime/handover.js';
import { runtimeScope } from '../lib/common/runtime-scope.js';

const message = (MessageText, ChannelId, MessageId) => ({ MessageText, ChannelId, MessageId });
const stats = name => handovers().find(row => row.name === name);
const tick = () => new Promise(resolve => setImmediate(resolve));

test('oldest eligible message wins, five independent sessions run, completion is idempotent', async () => {
  const finish = beginHandover('fifo', ['run']);
  const context = new AsyncLocalStorage();
  const started = [];
  const releases = new Map();
  const sessions = ['a', 'a', 'b', 'b', 'c', 'd', 'e', 'f'];
  sessions.forEach((key, i) =>
    context.run(i, () => {
      assert.ok(
        bufferMessage(message('run', key, String(i)), done => {
          started.push(context.getStore());
          releases.set(i, done);
        })
      );
    })
  );
  finish(true);
  assert.deepEqual(started, [0, 2, 4, 5, 6]);
  releases.get(2)();
  releases.get(2)();
  await tick();
  assert.deepEqual(started, [0, 2, 4, 5, 6, 3]);
  releases.get(0)();
  await tick();
  assert.deepEqual(started, [0, 2, 4, 5, 6, 3, 1]);
  releases.get(2)();
  await tick();
  assert.equal(stats('fifo').pending, 1);
  releases.get(4)();
  await tick();
  assert.equal(started.at(-1), 7);
  for (const done of releases.values()) done();
  await tick();
  assert.equal(bufferMessage(message('run', 'a', '0'), assert.fail), false);
});

test('nested reload pauses an active drain, exceptions release slots, ambiguous commands bypass gates', async () => {
  const finish = beginHandover('nested', ['nested']);
  const other = beginHandover('other', ['nested']);
  assert.equal(bufferMessage(message('nested', 'x', 'ambiguous'), assert.fail), false);
  other(false);
  let resume;
  const seen = [];
  bufferMessage(message('nested', 'a', '1'), () => {
    resume = beginHandover('nested');
    throw Error('sync');
  });
  bufferMessage(message('nested', 'a', '2'), async () => {
    seen.push(2);
    throw Error('async');
  });
  bufferMessage(message('nested', 'a', '3'), done => {
    seen.push(3);
    done();
  });
  finish(true);
  assert.deepEqual(seen, []);
  resume(true);
  resume(false);
  await tick();
  assert.deepEqual(seen, [2, 3]);
  assert.equal(stats('nested').pending, 0);
});

test('timeout and failed reload free pending slots without forgetting duplicate IDs', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const finish = beginHandover('expired', ['expire']);
  for (let i = 0; i < 30; i++) bufferMessage(message('expire', 'a', String(i)), assert.fail);
  t.mock.timers.tick(14999);
  assert.equal(stats('expired').pending, 30);
  t.mock.timers.tick(1);
  bufferMessage(message('expire', 'a', '0'), assert.fail);
  bufferMessage(message('expire', 'a', 'new'), assert.fail);
  finish(false);
  t.mock.timers.tick(15000);
  assert.deepEqual(stats('expired'), { name: 'expired', pending: 0, queued: 31, dispatched: 0, expired: 30, rejected: 2 });
});

test('global and per-gate bounds survive failure and runtime isolation', () => {
  const scope = { resources: new Map(), cleanups: new Set() };
  const ends = [];
  for (let i = 0; i < 7; i++) {
    const cmd = 'bulk' + i;
    ends.push(beginHandover(cmd, [cmd]));
    for (let j = 0; j < 501; j++) bufferMessage(message(cmd, String(j % 20), String(j)), assert.fail);
  }
  assert.equal(stats('bulk0').rejected, 1);
  assert.equal(stats('bulk6').rejected, 501);
  let finish;
  runtimeScope.run(scope, () => {
    finish = beginHandover('bulk0', ['bulk0']);
    bufferMessage(message('bulk0', '1', '1'), assert.fail);
    assert.equal(stats('bulk0').pending, 1);
  });
  for (const cleanup of scope.cleanups) cleanup();
  scope.disposed = true;
  finish(true);
  ends[0](false);
  bufferMessage(message('bulk6', '1', '1'), assert.fail);
  assert.equal(stats('bulk6').pending, 1);
  for (const end of ends) end(false);
  assert.ok(handovers().every(g => g.pending === 0));
});

test('a new reload updates commands while preserving queued work and per-session locks', async () => {
  const seen = [];
  let release;
  const queue = (command, id) => bufferMessage(message(command, 'a', id), done => {
    seen.push(id);
    done();
  });
  const first = beginHandover('changing', ['previous', 'keep']);
  bufferMessage(message('previous', 'a', 'busy'), done => { release = done; });
  queue('previous', 'queued');
  first(true);
  const second = beginHandover('changing', ['next', 'keep']);
  const nested = beginHandover('changing', ['ignored']);
  assert.equal(queue('previous', 'removed'), false);
  assert.equal(queue('ignored', 'inner'), false);
  assert.equal(queue('next', 'new'), true);
  assert.equal(queue('keep', 'kept'), true);
  nested(false);
  second(true);
  assert.deepEqual(seen, []);
  const disabled = beginHandover('changing', []);
  assert.equal(queue('keep', 'disabled'), false);
  release();
  await tick();
  assert.deepEqual(seen, []);
  disabled(true);
  assert.deepEqual(seen, ['queued', 'new', 'kept']);
  assert.equal(stats('changing').pending, 0);
  assert.equal(queue('next', 'after'), false);
});

test('successful promises and late failures release their own slot exactly once', async () => {
  const finish = beginHandover('promises', ['promises']);
  const first = Promise.withResolvers();
  const late = Promise.withResolvers();
  const seen = [];
  let release;
  bufferMessage(message('promises', 'a', 'first'), () => first.promise);
  bufferMessage(message('promises', 'a', 'second'), done => {
    seen.push('second');
    done();
    return late.promise;
  });
  bufferMessage(message('promises', 'a', 'third'), done => {
    seen.push('third');
    release = done;
  });
  bufferMessage(message('promises', 'a', 'last'), async () => { seen.push('last'); });
  finish(true);
  assert.deepEqual(seen, []);
  first.resolve();
  await tick();
  late.reject(Error('late failure'));
  await tick();
  assert.deepEqual(seen, ['second', 'third']);
  release();
  await tick();
  assert.deepEqual(seen, ['second', 'third', 'last']);
  assert.equal(bufferMessage(message('promises', 'a', 'after'), assert.fail), false);
});

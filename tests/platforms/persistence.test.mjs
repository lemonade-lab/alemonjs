import test from 'node:test';
import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeAtomicFileSync } from 'alemonjs/file-storage';
import { ContextStorage, TokenStorage } from '../../packages/wechat-clawbot/src/client.ts';

async function directory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'alemon-storage-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('ClawBot keeps both fields across 100 concurrent cursor and context updates', async t => {
  const dir = await directory(t);
  const a = new ContextStorage(dir);
  const b = new ContextStorage(dir);
  for (let i = 0; i < 100; i++) {
    const id = 'fake' + i;
    await Promise.all([a.save(id, { syncBuf: 'a' }), b.save(id, { contextToken: 'b' })]);
    assert.deepEqual(await a.load(id), { syncBuf: 'a', contextToken: 'b' });
  }
  assert.equal((await readdir(dir)).length, 100);
});

test('ClawBot preserves unreadable context, recovers the queue and orders credential deletion', async t => {
  const dir = await directory(t);
  const store = new ContextStorage(dir);
  const file = join(dir, 'context_test.json');
  await writeFile(file, '{');
  await assert.rejects(store.save('test', { syncBuf: 'x' }), SyntaxError);
  assert.equal(await readFile(file, 'utf8'), '{');
  await writeFile(file, '{}');
  await store.save('test', { syncBuf: 'next' });
  assert.equal((await store.load('test')).syncBuf, 'next');
  const tokens = new TokenStorage(dir);
  await Promise.all([tokens.save({ userId: 'test' }), tokens.delete()]);
  assert.equal(await tokens.load(), undefined);
});

test('sync replacement retries transient failures and retains the last valid file on denial', async t => {
  const dir = await directory(t);
  const file = join(dir, 'state.json');
  const rename = fs.renameSync;
  t.after(() => {
    fs.renameSync = rename;
    syncBuiltinESMExports();
  });
  let attempts = 0;
  fs.renameSync = (...args) => {
    if (++attempts !== 2) throw Object.assign(new Error('busy'), { code: 'EPERM' });
    return rename(...args);
  };
  syncBuiltinESMExports();
  writeAtomicFileSync(file, 'one');
  assert.equal(attempts, 2);
  assert.throws(() => writeAtomicFileSync(file, 'two'), { code: 'EPERM' });
  assert.equal(attempts, 5);
  assert.equal(await readFile(file, 'utf8'), 'one');
  assert.deepEqual(await readdir(dir), ['state.json']);
});

test('ClawBot folds a burst into the newest cursor and token during backoff', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = new ContextStorage(await directory(t));
  const writes = [];
  const warnings = [];
  const warn = err => warnings.push(err);
  store.save = async (id, update) => {
    writes.push(update);
    if (writes.length === 1) throw new Error('busy');
  };
  store.schedule('bot', { syncBuf: 'old' }, warn);
  for (let i = 0; i < 100; i++) store.schedule('bot', { syncBuf: String(i) }, warn);
  await new Promise(resolve => setImmediate(resolve));
  store.schedule('bot', { contextToken: 'latest' }, warn);
  assert.equal(writes.length, 1);
  assert.equal(warnings.length, 1);
  t.mock.timers.tick(30_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(writes, [{ syncBuf: 'old' }, { syncBuf: '99', contextToken: 'latest' }]);
});

test('CBP keeps status fields and event history across replacements', async t => {
  const dir = await directory(t);
  const { publishCBPFileEvent, publishCBPFileReady } = await import('../../packages/alemonjs/lib/core/cbp/file-transport.js');
  const before = { ...process.env };
  t.after(() => {
    for (const key of ['ALEMON_CBP_FILE_TRANSPORT', 'ALEMON_CBP_FILE_DIR', 'ALEMON_CBP_FILE_MAX_EVENTS']) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  });
  process.env.ALEMON_CBP_FILE_TRANSPORT = '1';
  process.env.ALEMON_CBP_FILE_DIR = dir;
  process.env.ALEMON_CBP_FILE_MAX_EVENTS = '2';
  publishCBPFileReady({ ready: true });
  for (const id of ['one', 'two', 'three']) {
    publishCBPFileEvent({ protocol: 'cbp', version: 1, type: 'event', id, timestamp: 1, payload: { name: 'connection.ready', event: { id } } });
  }
  const status = JSON.parse(await readFile(join(dir, 'status.json'), 'utf8'));
  assert.deepEqual(status.cbp, { ready: true });
  assert.equal(status.connection.id, 'three');
  const lines = (await readFile(join(dir, 'events.jsonl'), 'utf8')).trim().split('\n');
  assert.deepEqual(lines.map(line => JSON.parse(line).id), ['two', 'three']);
});

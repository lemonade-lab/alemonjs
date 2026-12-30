import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, rmSync, symlinkSync, linkSync, writeFileSync, readFileSync, readdirSync, existsSync, renameSync, unlinkSync } from 'node:fs';
import { pipeline, finished } from 'node:stream/promises';
import { buffer } from 'node:stream/consumers';
import { Readable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getConfig, getCurrentAppName, shutdownLogger, withEventContext } from 'alemonjs';
import { createFileStore } from '@alemonjs/db';

const dir = mkdtempSync(join(tmpdir(), 'alemon-db-'));
process.env.CFG_PATH = join(dir, 'alemon.config.yaml');
after(async () => {
  getConfig().dispose();
  rmSync(dir, { recursive: true, force: true });
  await shutdownLogger();
});
getConfig().saveValue({ db: { filesDir: join(dir, 'files') } });
test('plugin files stay in their configured directory', async () => {
  const a = createFileStore('@group/a');
  const b = createFileStore('b');
  assert.throws(() => createFileStore(), /显式传入插件名称/);
  const inApp = (appName, run) => withEventContext({}, () => {}, run, { appName });
  assert.throws(() => inApp('../bad', () => createFileStore()), /无效的插件名称/);
  assert.throws(() => inApp('b', () => createFileStore('')), /无效的插件名称/);
  const bound = await inApp('@group/a', async () => {
    await Promise.resolve();
    assert.equal(getCurrentAppName(), '@group/a');
    return createFileStore();
  });
  assert.deepEqual(await a.readdir(), []);
  await a.writeFile('one/data', 'hello');
  await inApp('b', async () => {
    assert.equal(await createFileStore().exists('one/data'), false);
    assert.equal(await bound.readFile('one/data', 'utf8'), 'hello');
    assert.equal(await createFileStore('@group/a').readFile('one/data', 'utf8'), 'hello');
  });
  await a.appendFile('one/data', '!');
  assert.equal(await a.readFile('one/data', 'utf8'), 'hello!');
  assert.equal(await b.exists('one/data'), false);
  await a.rename('one/data', 'two/bin');
  assert.equal((await a.stat('two/bin')).size, 6);
  await a.unlink('two/bin');
  assert.equal(await a.exists('two/bin'), false);
  assert.throws(() => createFileStore('../a'));
  symlinkSync(dir, join(dir, 'files', '@group', 'a', 'outside'));
  for (const path of ['../file', '/tmp/file', 'C:\\file', 'outside/file', 'one/../../file', '']) {
    await assert.rejects(a.writeFile(path, 'no'));
  }
});

test('mkdir creates the plugin namespace but respects nonrecursive and exclusive modes', async () => {
  const files = createFileStore('@org/dirs');
  await assert.rejects(files.mkdir('missing/child', { recursive: false }), { code: 'ENOENT' });
  assert.equal(await files.exists('missing'), false);
  await files.mkdir('top', { recursive: false });
  await assert.rejects(files.mkdir('top', { recursive: false }), { code: 'EEXIST' });
  await files.mkdir('top');
  const jobs = await Promise.allSettled(Array.from({ length: 16 }, () => createFileStore('@org/dirs').mkdir('new/lock', { exclusive: true })));
  assert.equal(jobs.filter(x => x.status === 'fulfilled').length, 1);
  assert.ok(jobs.filter(x => x.status === 'rejected').every(x => x.reason.code === 'EEXIST'));
});

test('writeFile supports encoding, append, cancellation and atomic exclusive creation', async () => {
  const files = createFileStore('writes');
  const jobs = await Promise.allSettled(Array.from({ length: 16 }, (_, i) => files.writeFile('job/result', String(i), { flag: 'wx' })));
  assert.equal(jobs.filter(x => x.status === 'fulfilled').length, 1);
  assert.ok(jobs.filter(x => x.status === 'rejected').every(x => x.reason.code === 'EEXIST'));
  assert.equal(await files.readFile('job/result', 'utf8'), String(jobs.findIndex(x => x.status === 'fulfilled')));
  await files.writeFile('hex', '4142', { encoding: 'hex', flag: 'ax' });
  await files.writeFile('hex', 'C', { flag: 'a' });
  await assert.rejects(files.writeFile('hex', 'bad', { flag: 'ax' }), { code: 'EEXIST' });
  await assert.rejects(files.writeFile('hex', 'bad', { flag: 'invalid' }));
  await assert.rejects(files.writeFile('hex', 'bad', { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.equal(await files.readFile('hex', 'utf8'), 'ABC');
});

test('native streams handle backpressure, inclusive byte ranges, offset writes and open failures', async () => {
  const files = createFileStore('streams');
  const data = Buffer.alloc(128 * 1024);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  const dest = files.createWriteStream('nested/data', { flags: 'wx', highWaterMark: 512 });
  await pipeline(Readable.from([data.subarray(0, 777), data.subarray(777)]), dest);
  assert.ok(dest.closed);
  assert.deepEqual(await buffer(files.createReadStream('nested/data', { start: 510, end: 1030, highWaterMark: 127 })), data.subarray(510, 1031));
  assert.deepEqual(await buffer(files.createReadStream('nested/data', { start: 0, end: 0 })), data.subarray(0, 1));
  await assert.rejects(pipeline(Readable.from(['bad']), files.createWriteStream('nested/data', { flags: 'wx' })), { code: 'EEXIST' });
  await assert.rejects(buffer(files.createReadStream('missing')), { code: 'ENOENT' });
  await pipeline(files.createReadStream('nested/data'), files.createWriteStream('copy'));
  assert.deepEqual(await files.readFile('copy'), data);
  const patch = files.createWriteStream('copy', { flags: 'r+', start: 5 });
  patch.end('abc');
  await finished(patch);
  data.write('abc', 5);
  assert.deepEqual(await files.readFile('copy'), data);
});

test('utimes accepts dates and epoch seconds, removal honors force and directory boundaries', async () => {
  const files = createFileStore('remove');
  await files.writeFile('tree/x/data', 'x');
  await files.utimes('tree/x/data', new Date('2020-01-01T00:00:00Z'), 1609459200);
  const info = await files.stat('tree/x/data');
  assert.equal(info.atimeMs, 1577836800000);
  assert.equal(info.mtimeMs, 1609459200000);
  await assert.rejects(files.utimes('missing', 1, 2), { code: 'ENOENT' });
  await assert.rejects(files.rmdir('tree'));
  await assert.rejects(files.rm('tree'));
  await assert.rejects(files.rmdir('tree/x/data', { recursive: true }), { code: 'ENOTDIR' });
  assert.equal(await files.readFile('tree/x/data', 'utf8'), 'x');
  await files.rm('tree/x/data');
  await files.rmdir('tree/x');
  await files.writeFile('tree/y/z', 'z');
  await files.rmdir('tree', { recursive: true });
  await assert.rejects(files.rm('tree'), { code: 'ENOENT' });
  await files.rm('tree', { recursive: true, force: true });
  await files.writeFile('clean/sub/file', 'a');
  await files.rm('clean', { recursive: true });
  assert.deepEqual(await files.readdir(), []);
});

test('recursive removal, timestamps and streams cannot escape via relative paths or links', async () => {
  const files = createFileStore('secure');
  await files.mkdir('sub');
  const base = join(dir, 'files', 'secure');
  const outside = join(dir, 'outside.txt');
  writeFileSync(outside, 'protected');
  symlinkSync(dir, join(base, 'link'));
  linkSync(outside, join(base, 'hard'));
  for (const path of ['../outside.txt', '.', 'sub/../x', 'link', 'link/outside.txt', 'hard']) {
    await assert.rejects(files.rm(path, { recursive: true, force: true }));
    await assert.rejects(files.rmdir(path, { recursive: true }));
    await assert.rejects(files.utimes(path, 1, 1));
    await assert.rejects(buffer(files.createReadStream(path)));
    await assert.rejects(pipeline(Readable.from(['bad']), files.createWriteStream(path)));
  }
  symlinkSync(dir, join(base, 'sub', 'external'));
  await files.rm('sub', { recursive: true });
  assert.equal(readFileSync(outside, 'utf8'), 'protected');
});

test('streaming and recursive cleanup stay isolated across named stores sharing a root', async () => {
  const filesDir = join(dir, 'files');
  getConfig().saveValue({ db: { filesDir, instances: { left: { filesDir }, right: { filesDir } } } });
  const left = createFileStore({ instance: 'left', name: 'demo' });
  const right = createFileStore({ instance: 'right', name: 'demo' });
  await Promise.all([left, right].map((store, index) => pipeline(Readable.from([String(index)]), store.createWriteStream('shared/file', { flags: 'wx' }))));
  await left.rm('shared', { recursive: true });
  assert.equal(await left.exists('shared'), false);
  assert.equal((await buffer(right.createReadStream('shared/file'))).toString(), '1');
});

function local(name) {
  return join(dir, 'files', name);
}

async function chunk(stream, data = 'part') {
  await new Promise((resolve, reject) => stream.write(data, error => (error ? reject(error) : resolve())));
}

test('failed input, early destroy and late errors preserve the previous committed file', async () => {
  const store = createFileStore('commit');
  await store.writeFile('existing', 'old');
  await assert.rejects(pipeline(store.createReadStream('missing'), store.createWriteStream('existing')), { code: 'ENOENT' });
  const early = store.createWriteStream('existing');
  const closed = finished(early);
  early.destroy();
  await assert.rejects(closed, { code: 'ERR_STREAM_PREMATURE_CLOSE' });
  const controller = new AbortController();
  const pending = store.writeFile('existing', 'cancelled', { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(await store.readFile('existing', 'utf8'), 'old');
  const stream = store.createWriteStream('existing', { atomic: true });
  await chunk(stream);
  assert.equal(await store.readFile('existing', 'utf8'), 'old');
  assert.deepEqual(await store.readdir(), ['existing']);
  const result = finished(stream);
  stream.destroy(new Error('source failed'));
  await assert.rejects(result, /source failed/);
  assert.equal(await store.readFile('existing', 'utf8'), 'old');
  assert.deepEqual(readdirSync(local('commit')), ['existing']);
  await pipeline(store.createReadStream('existing'), store.createWriteStream('existing'));
  assert.equal(await store.readFile('existing', 'utf8'), 'old');
  await assert.rejects(store.writeFile('existing', {}, { atomic: true }));
  assert.deepEqual(readdirSync(local('commit')), ['existing']);
  const success = store.createWriteStream('existing');
  const flushed = new Promise(resolve => success.once('finish', () => resolve(readFileSync(join(local('commit'), 'existing'), 'utf8'))));
  success.end('new');
  await finished(success);
  assert.equal(await flushed, 'new');
});

test('failed exclusive streams can retry and never unlink a replacement', async () => {
  const store = createFileStore('rollback');
  for (const replace of [false, true]) {
    const path = replace ? 'replace' : 'retry';
    const stream = store.createWriteStream(path, { flags: 'wx' });
    await chunk(stream);
    if (replace) {
      await store.unlink(path);
      await store.writeFile(path, 'other', { flag: 'wx' });
    }
    const result = finished(stream);
    stream.destroy(new Error('interrupted'));
    await assert.rejects(result, /interrupted/);
    if (replace) assert.equal(await store.readFile(path, 'utf8'), 'other');
    else await store.writeFile(path, 'new', { flags: 'wx' });
  }
  const partial = store.createWriteStream('resumable', { flags: 'wx', cleanupOnError: false });
  await chunk(partial);
  const result = finished(partial);
  partial.destroy(new Error('stopped'));
  await assert.rejects(result, /stopped/);
  assert.equal(await store.readFile('resumable', 'utf8'), 'part');
});

test('atomic exclusive streams commit once, late conflicts leave no staging files', async () => {
  const store = createFileStore('publish');
  const streams = Array.from({ length: 8 }, () => store.createWriteStream('winner', { flag: 'wx', atomic: true }));
  await Promise.all(streams.map((s, i) => chunk(s, String(i))));
  assert.equal(await store.exists('winner'), false);
  const results = await Promise.allSettled(
    streams.map(s => {
      const done = finished(s);
      s.end();
      return done;
    })
  );
  const win = results.findIndex(r => r.status === 'fulfilled');
  assert.ok(win >= 0);
  assert.equal(results.filter(r => r.reason?.code === 'EEXIST').length, 7);
  assert.equal(await store.readFile('winner', 'utf8'), String(win));
  assert.deepEqual(readdirSync(local('publish')), ['winner']);
});

test('rm snapshots options synchronously and serializes with staged writes across instances', async () => {
  const store = createFileStore('snapshot');
  const second = createFileStore('snapshot');
  await store.writeFile('tree/file', 'original');
  const options = { recursive: false, force: false };
  const first = store.rm('tree', options);
  options.recursive = true;
  await assert.rejects(first);
  const operation = store.rm('absent', options);
  options.force = true;
  await assert.rejects(operation, { code: 'ENOENT' });
  const out = store.createWriteStream('tree/file');
  await chunk(out);
  await assert.rejects(second.rm('tree', { recursive: true, force: true }), { code: 'EBUSY' });
  await assert.rejects(second.rename('tree', 'moved'), { code: 'EBUSY' });
  out.end();
  await finished(out);
  await second.rm('tree', options);
  assert.equal(await store.exists('tree'), false);
});

test('flag aliases, conflicts, invalid settings and stream ranges fail safely', async () => {
  const s = createFileStore('check');
  await s.writeFile('x', 'original');
  await assert.rejects(s.writeFile('x', 'bad', { flags: 'wx' }), { code: 'EEXIST' });
  await assert.rejects(pipeline(Readable.from(['bad']), s.createWriteStream('x', { flag: 'wx' })), { code: 'EEXIST' });
  for (const options of [{ flag: 'wx', flags: 'w' }, { flgas: 'wx' }, { flags: null }, { atomic: 'yes' }, { atomic: true, flag: 'a' }]) {
    await assert.rejects(s.writeFile('x', 'bad', options), TypeError);
    assert.throws(() => s.createWriteStream('x', options), TypeError);
  }
  for (const options of [{ highWaterMark: 0 }, { highWaterMark: -1 }, { highWaterMark: 1.5 }, { start: NaN }, { start: -1 }]) {
    assert.throws(() => s.createReadStream('x', options), RangeError);
    assert.throws(() => s.createWriteStream('x', options), RangeError);
  }
  assert.throws(() => s.createReadStream('x', { start: 4, end: 3 }), RangeError);
  assert.throws(() => s.createWriteStream('x', { flags: 'a', start: 1 }), TypeError);
  assert.equal(await s.readFile('x', 'utf8'), 'original');
  await s.writeFile('x', '+', { flags: 'a' });
  assert.equal(await s.readFile('x', 'utf8'), 'original+');
});

test('mixed exclusive writers have one winner even with both aliases', async () => {
  const results = await Promise.allSettled(
    Array.from({ length: 48 }, (_, i) => {
      const store = createFileStore('mixed');
      return i % 2 ? store.writeFile('out', String(i), { flags: 'wx' }) : pipeline(Readable.from([String(i)]), store.createWriteStream('out', { flag: 'wx' }));
    })
  );
  assert.equal(results.filter(r => r.reason?.code === 'EEXIST').length, 47);
  assert.equal(await createFileStore('mixed').readFile('out', 'utf8'), String(results.findIndex(r => r.status === 'fulfilled')));
});

test('unicode filenames round-trip and plugin case aliases never share files', async () => {
  const s = createFileStore('caseDemo');
  await s.writeFile('pic-😀', 'ok');
  assert.equal(await s.readFile('pic-😀', 'utf8'), 'ok');
  await s.writeFile('pic-\ufffd', 'safe');
  for (const path of ['pic-\ud800', 'pic-\udc00']) {
    await assert.rejects(s.writeFile(path, 'bad'));
    await assert.rejects(s.rm(path, { force: true }));
    await assert.rejects(buffer(s.createReadStream(path)));
  }
  assert.equal(await s.readFile('pic-\ufffd', 'utf8'), 'safe');
  const other = createFileStore('CaseDemo');
  if (existsSync(local('CaseDemo'))) {
    await assert.rejects(other.readFile('pic-😀'), /大小写/);
    await assert.rejects(other.rm('pic-😀'), /大小写/);
  } else assert.equal(await other.exists('pic-😀'), false);
});

test('an external parent change between stream open and commit aborts the replacement', async () => {
  const s = createFileStore('identity');
  await s.writeFile('dir/value', 'old');
  const out = s.createWriteStream('dir/value');
  await chunk(out);
  const root = local('identity');
  renameSync(join(root, 'dir'), join(root, 'previous'));
  symlinkSync(join(root, 'previous'), join(root, 'dir'));
  const result = finished(out);
  out.end();
  await assert.rejects(result);
  assert.equal(readFileSync(join(root, 'previous', 'value'), 'utf8'), 'old');
  unlinkSync(join(root, 'dir'));
  renameSync(join(root, 'previous'), join(root, 'dir'));
  await s.rm('dir', { recursive: true });
});

test('publication errors surface before finish and release resources for a retry', async () => {
  const store = createFileStore('publishFailure');
  const stream = store.createWriteStream('target');
  let published = false;
  stream.on('finish', () => {
    published = true;
  });
  await chunk(stream);
  await store.mkdir('target');
  const closed = finished(stream);
  stream.end();
  await assert.rejects(closed);
  assert.equal(published, false);
  assert.deepEqual(readdirSync(local('publishFailure')), ['target']);
  await store.rmdir('target');
  await store.writeFile('target', 'retry', { atomic: true, flags: 'wx' });
  assert.equal(await store.readFile('target', 'utf8'), 'retry');
});

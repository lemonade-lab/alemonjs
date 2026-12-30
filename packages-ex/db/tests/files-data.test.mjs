import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { mkdtempSync, readdirSync, rmSync, symlinkSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { finished } from 'node:stream/promises';
import { getConfig, shutdownLogger } from 'alemonjs';
import { createFileStore } from '@alemonjs/db';

const dir = mkdtempSync(join(tmpdir(), 'db-enhanced-'));
const root = join(dir, 'files');
process.env.CFG_PATH = join(dir, 'config.yaml');
getConfig().saveValue({ db: { filesDir: root, instances: { other: { filesDir: root } } } });
after(async () => {
  getConfig().dispose();
  await shutdownLogger();
  rmSync(dir, { recursive: true, force: true });
});
const normal = name => createFileStore(name);
const other = name => createFileStore({ name, instance: 'other' });
const conflict = { code: 'VERSION_CONFLICT' };
const turn = () => new Promise(resolve => setImmediate(resolve));
function gate() {
  let release;
  const wait = new Promise(resolve => {
    release = resolve;
  });
  return { wait, release };
}
async function collect(iterator) {
  const paths = [];
  for await (const entry of iterator) paths.push(entry.path);
  return paths.sort();
}
function race(results, n, code) {
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => r.reason?.code === code).length, n - 1);
  return results.findIndex(r => r.status === 'fulfilled');
}

test('JSON fallback only on missing files and strict decoding without payload disclosure', async () => {
  const s = normal('json');
  const options = { defaultValue: { name: 'default' } };
  assert.deepEqual(await s.readJSON('profile', options), options.defaultValue);
  assert.equal(await s.exists('profile'), false);
  await assert.rejects(s.readJSON('profile'), { code: 'ENOENT' });
  for (const value of [false, null, 0, '', [], { name: '玩家', level: 1 }]) {
    await s.writeJSON('profile', value, { space: 0 });
    assert.deepEqual(await s.readJSON('profile', options), value);
    assert.equal(await s.readFile('profile', 'utf8'), JSON.stringify(value));
  }
  await s.mkdir('folder');
  await assert.rejects(s.readJSON('folder', options));
  for (const invalid of [Buffer.from('{"secret":"private-data"'), Buffer.from([34, 255, 34]), Buffer.alloc(0)]) {
    await s.writeFile('profile', invalid);
    await assert.rejects(s.readJSON('profile', options), error => error.code === 'INVALID_JSON' && !String(error).includes('private-data'));
    await assert.rejects(
      s.updateJSON('profile', () => assert.fail('callback must not run'), options),
      { code: 'INVALID_JSON' }
    );
    assert.deepEqual(await s.readFile('profile'), invalid);
  }
});

test('failed serialization and callbacks preserve old bytes and release the update queue', async () => {
  const s = normal('failures');
  const cycle = {};
  cycle.self = cycle;
  await s.writeJSON('v', 1);
  for (const bad of [undefined, 1n, cycle]) {
    await assert.rejects(s.writeJSON('v', bad));
    await assert.rejects(s.updateJSON('v', () => bad));
  }
  await assert.rejects(s.writeJSON('v', 1, { space: 11 }));
  await assert.rejects(s.update('v', () => null));
  await assert.rejects(
    s.updateJSON('v', async () => {
      throw Error('caller');
    }),
    /caller/
  );
  await assert.rejects(
    s.updateJSON('v', () => s.updateJSON('v', () => 0)),
    /嵌套/
  );
  assert.equal(await s.readJSON('v'), 1);
  assert.equal(await s.updateJSON('v', n => n + 1), 2);
  assert.deepEqual(readdirSync(join(root, 'failures')), ['v']);
});

test('mixed binary and JSON updates serialize across handles without blocking unrelated keys', { timeout: 8000 }, async () => {
  const a = normal('concurrent'),
    b = normal('concurrent');
  const started = gate(),
    resume = gate();
  const initial = { n: 0 };
  const first = a.updateJSON(
    'v',
    async obj => {
      obj.n++;
      started.release();
      await resume.wait;
      return obj;
    },
    { defaultValue: initial }
  );
  await started.wait;
  const calls = Array.from({ length: 31 }, (_, i) =>
    i % 2
      ? a.update('v', value => JSON.stringify({ n: JSON.parse(value).n + 1 }))
      : b.updateJSON('v', async obj => {
          await turn();
          return { n: obj.n + 1 };
        })
  );
  assert.equal(await b.updateJSON('different', () => 42), 42);
  assert.equal(await other('concurrent').updateJSON('v', () => 7), 7);
  resume.release();
  await Promise.all([first, ...calls]);
  assert.deepEqual(initial, { n: 0 });
  assert.deepEqual(await b.readJSON('v'), { n: 32 });
  assert.equal(
    (
      await a.update('new', data => {
        assert.equal(data, null);
        return 'hello';
      })
    ).toString(),
    'hello'
  );
});

test('conditional creates and updates have one winner, stale versions never overwrite', async () => {
  const s = normal('conditions');
  const jobs = fn => Promise.allSettled(Array.from({ length: 12 }, (_, i) => fn(normal('conditions'), i)));
  const created = race(await jobs((store, i) => store.writeJSON('v', { i }, { ifNoneMatch: '*' })), 12, conflict.code);
  const { data, etag } = await s.readJSONWithETag('v');
  assert.deepEqual(data, { i: created });
  assert.equal((await s.readWithETag('v')).etag, etag);
  const winner = race(await jobs((store, i) => store.writeFile('v', 'updated-' + i, { ifMatch: etag })), 12, conflict.code);
  await assert.rejects(s.writeJSON('v', 'stale', { ifMatch: etag }), conflict);
  assert.equal(await s.readFile('v', 'utf8'), 'updated-' + winner);
  await s.unlink('v');
  await assert.rejects(s.writeFile('v', 'deleted', { ifMatch: etag }), conflict);
  for (const options of [
    { ifMatch: undefined },
    { ifNoneMatch: undefined },
    { ifMatch: 'bad' },
    { ifMatch: etag, ifNoneMatch: '*' },
    { ifNoneMatch: 'foo' },
    { ifMatch: etag, atomic: false },
    { ifMatch: etag, flag: 'a' }
  ]) {
    await assert.rejects(s.writeFile('v', 'bad', options), TypeError);
  }
  assert.deepEqual(readdirSync(join(root, 'conditions')), []);
});

test('intervening writes conflict at commit without replaying the update or stream', async () => {
  const s = normal('late');
  await s.writeJSON('v', 1);
  let calls = 0;
  await assert.rejects(
    s.updateJSON('v', async old => {
      calls++;
      await normal('late').writeJSON('v', 2);
      return old + 100;
    }),
    conflict
  );
  assert.equal(calls, 1);
  const { etag } = await s.readWithETag('v');
  const stream = s.createWriteStream('v', { ifMatch: etag });
  await new Promise((resolve, reject) => stream.write('bad', e => (e ? reject(e) : resolve())));
  await s.writeJSON('v', 3);
  const done = finished(stream);
  stream.end();
  await assert.rejects(done, conflict);
  assert.equal(await s.readJSON('v'), 3);
  const patch = s.createWriteStream('v', { flags: 'r+' });
  await new Promise((resolve, reject) => patch.write('4', e => (e ? reject(e) : resolve())));
  await assert.rejects(s.writeJSON('v', 5, { ifMatch: (await s.readWithETag('v')).etag }), conflict);
  patch.end();
  await finished(patch);
  assert.deepEqual(readdirSync(join(root, 'late')), ['v']);
});

test('aborting an update while waiting or running rolls back only that update', async () => {
  const s = normal('cancel');
  const ac = new AbortController();
  const first = s.updateJSON(
    'v',
    async () => {
      await turn();
      ac.abort();
      return 1;
    },
    { signal: ac.signal }
  );
  const second = s.updateJSON('v', () => assert.fail('cancelled callback'), { signal: ac.signal });
  const results = await Promise.allSettled([first, second]);
  assert.ok(results.every(r => r.reason?.name === 'AbortError'));
  assert.equal(await s.exists('v'), false);
  assert.equal(await s.updateJSON('v', () => 9), 9);
});

test('file copies stream into independent atomic destinations and honor exclusive creation', async () => {
  const s = normal('copies');
  const bytes = Buffer.alloc(400000, 21);
  await s.writeFile('from', bytes);
  const results = await Promise.allSettled(Array.from({ length: 8 }, () => s.copyFile('from', 'dest/value', { exclusive: true })));
  race(results, 8, 'EEXIST');
  await s.writeFile('from', 'new');
  assert.deepEqual(await s.readFile('dest/value'), bytes);
  await assert.rejects(s.copyFile('absent', 'dest/value'), { code: 'ENOENT' });
  await assert.rejects(s.copyFile('from', 'dest/value', { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(await s.readFile('dest/value'), bytes);
  await s.copyFile('from', 'dest/value');
  assert.equal(await s.readFile('dest/value', 'utf8'), 'new');
  assert.deepEqual(readdirSync(join(root, 'copies', 'dest')), ['value']);
});

test('directory traversal, empty directories, relative paths, cancellation and recursive copy', async () => {
  const s = normal('tree');
  await s.mkdir('pack/empty');
  await s.writeJSON('pack/sub/data', 1);
  await s.writeFile('pack/x', 'abc');
  assert.deepEqual((await s.readdir('pack')).sort(), ['empty', 'sub', 'x']);
  assert.equal((await s.readdir({ withFileTypes: true }))[0].isDirectory(), true);
  const entries = await s.readdir('pack', { withFileTypes: true });
  assert.deepEqual(
    entries.filter(e => e.isFile()).map(e => e.path),
    ['pack/x']
  );
  assert.deepEqual(await collect(s.opendir('pack')), ['pack/empty', 'pack/sub', 'pack/x']);
  assert.deepEqual(await collect(s.walk('pack', { maxDepth: 1 })), await collect(s.opendir('pack')));
  assert.deepEqual(await collect(s.walk('pack')), ['pack/empty', 'pack/sub', 'pack/sub/data', 'pack/x']);
  await assert.rejects(collect(s.walk('pack', { maxDepth: -1 })), RangeError);
  const controller = new AbortController();
  const walk = s.walk('pack', { signal: controller.signal });
  await walk.next();
  controller.abort();
  await assert.rejects(walk.next(), { name: 'AbortError' });
  for await (const entry of s.opendir('pack')) {
    assert.ok(entry.name);
    break;
  }
  await assert.rejects(s.cp('pack', 'clone'), { code: 'EISDIR' });
  await s.cp('pack', 'clone', { recursive: true, exclusive: true });
  await assert.rejects(s.cp('pack', 'clone', { recursive: true, exclusive: true }), { code: 'EEXIST' });
  assert.equal(await s.readJSON('clone/sub/data'), 1);
  assert.deepEqual(await s.readdir('clone/empty'), []);
  assert.equal(await other('tree').exists('clone'), false);
  for (const dest of ['pack', 'pack/sub/out', '../out', '/root']) await assert.rejects(s.cp('pack', dest, { recursive: true }));
});

test('copy and traversal reject links and do not expose active staged files', async () => {
  const s = normal('safe');
  await s.writeFile('a/x', 'private');
  const stream = s.createWriteStream('a/pending');
  await new Promise((resolve, reject) => stream.write('data', e => (e ? reject(e) : resolve())));
  assert.deepEqual(await collect(s.walk('a')), ['a/x']);
  stream.end();
  await finished(stream);
  const base = join(root, 'safe');
  symlinkSync(dir, join(base, 'a', 'link'));
  await assert.rejects(collect(s.walk('a')), /链接/);
  await assert.rejects(s.copyFile('a/link/config.yaml', 'leak'));
  await assert.rejects(s.copyFile('a/x', 'a/link/bad'));
  await assert.rejects(s.cp('a', 'copy', { recursive: true }));
  linkSync(join(base, 'a', 'x'), join(base, 'hard'));
  await assert.rejects(s.copyFile('hard', 'leak'));
  assert.equal(await s.exists('leak'), false);
});

test('directory moves invalidate buffered entries and hard links are refused by typed iteration', async () => {
  const files = normal('changedTree');
  await files.writeFile('old/a', 'a');
  await files.writeFile('old/b', 'b');
  const iterator = files.opendir('old');
  assert.equal((await iterator.next()).done, false);
  await files.rename('old', 'moved');
  await files.mkdir('old');
  await assert.rejects(iterator.next(), { code: 'ESTALE' });
  linkSync(join(root, 'changedTree', 'moved', 'a'), join(root, 'changedTree', 'old', 'linked'));
  await assert.rejects(files.readdir('old', { withFileTypes: true }), /链接/);
  await assert.rejects(collect(files.walk('../outside', { maxDepth: 0 })), /无效/);
});

test('concurrent directory copies to the same exclusive root never merge', async () => {
  const files = normal('treeRace');
  await files.writeJSON('left/a', 1);
  await files.writeJSON('right/b', 2);
  const win = race(await Promise.allSettled(['left', 'right'].map(src => files.cp(src, 'out', { exclusive: true, recursive: true }))), 2, 'EEXIST');
  assert.deepEqual(await files.readdir('out'), [win === 0 ? 'a' : 'b']);
});

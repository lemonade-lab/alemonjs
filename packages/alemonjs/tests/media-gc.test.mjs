import test, { after } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { MediaGC, shutdownLogger } from 'alemonjs';
after(() => shutdownLogger());

function pool(t, extra = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'gc-contract-'));
  const remote = new Map();
  const deleted = [];
  const managers = [];
  let time = 1_000_000;
  let next = 0;
  const make = (overrides = {}) => {
    const gc = new MediaGC({
      directory,
      namespace: ['demo', 'bot', 'files'],
      maxItems: 100,
      now: () => time,
      owns: r => r.account === 'bot',
      validUntil: () => time + 3600000,
      isQuota: e => e.message === 'full',
      inventory: async () => [...remote.values()],
      remove: async r => {
        deleted.push(r.id);
        remote.delete(r.id);
      },
      graceMs: 100,
      idleMs: 1000,
      ...extra,
      ...overrides
    });
    managers.push(gc);
    return gc;
  };
  const upload = async () => {
    const id = 'file-' + ++next;
    const resource = { account: 'bot', id, reference: 'ref-' + id };
    remote.set(id, resource);
    return resource;
  };
  t.after(() => {
    managers.forEach(g => g.close());
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    gc: make(),
    make,
    remote,
    deleted,
    directory,
    upload,
    tick: ms => {
      time += ms;
    }
  };
}

test('minor GC retains hot entries, explicit reservations and manual promotions across registrations', async t => {
  const { gc, make, remote, upload, tick, deleted, directory } = pool(t);
  const hot = await gc.resolve('hot', upload);
  await gc.resolve('hot', upload);
  await gc.resolve('hot', upload);
  const cold = await gc.resolve('sensitive/file/path', upload);
  const saved = await gc.resolve('saved', upload);
  assert.equal((await gc.resolve('saved', upload, true)).id, saved.id);
  const first = await gc.hold([cold.reference]);
  const second = await gc.hold([cold.reference]);
  tick(1500);
  assert.equal(await gc.collect(), 0);
  await first();
  await first();
  tick(1500);
  assert.equal(await gc.collect(), 0);
  await second();
  tick(1500);
  assert.equal(await gc.collect(), 1);
  assert.deepEqual(deleted, [cold.id]);
  assert(!readFileSync(join(directory, readdirSync(directory)[0]), 'utf8').includes('sensitive/file/path'));
  gc.close();
  const restored = make();
  assert.equal((await restored.resolve('hot', upload)).id, hot.id);
  tick(7000);
  await restored.collect();
  assert.deepEqual([...remote.keys()], [saved.id]);
});

test('collection never adopts platform inventory, stale references, foreign tenants or unreadable records', async t => {
  const { gc, make, remote, upload, tick, deleted, directory } = pool(t);
  const original = await gc.resolve('one', upload);
  remote.set(original.id, { ...original, reference: 'reassigned' });
  await upload();
  tick(2000);
  assert.equal(await gc.collect('emergency'), 0);
  const file = join(directory, readdirSync(directory)[0]);
  writeFileSync(file, '{"partial"');
  const broken = make();
  await broken.collect('major');
  assert.equal(remote.size, 2);
  assert.deepEqual(deleted, []);
  await assert.rejects(
    broken.resolve('bad', async () => ({ ...original, account: 'other' })),
    /ownership/
  );
});

test('single-flight uploads, active references, automatic protection and a single quota retry', async t => {
  const { gc, upload, deleted, tick } = pool(t);
  const waiting = Promise.withResolvers();
  const create = async () => {
    await waiting.promise;
    return upload();
  };
  const batch = Array.from({ length: 12 }, (_, i) => gc.resolve('same', create, i === 10));
  waiting.resolve();
  const results = await Promise.all(batch);
  assert.equal(new Set(results.map(r => r.id)).size, 1);
  const expendable = await gc.resolve('temporary', upload);
  tick(120);
  let calls = 0;
  await assert.rejects(
    gc.resolve('new', async () => {
      calls++;
      throw new Error('full');
    }),
    /full/
  );
  assert.equal(calls, 2);
  assert.deepEqual(deleted, [expendable.id]);
  await assert.rejects(
    gc.resolve('other', async () => {
      calls++;
      throw new Error('full');
    }),
    /full/
  );
  assert.equal(calls, 3);
});

test('pressure responds to arrival rate, bounded sweeps and failed deletion backoff', async t => {
  const { gc, upload, deleted, tick, make } = pool(t, { maxItems: 10, batchSize: 2 });
  for (let i = 0; i < 5; i++) {
    await gc.resolve(String(i), upload);
    tick(20000);
  }
  assert.equal(deleted.length, 0);
  for (let i = 5; i < 9; i++) {
    await gc.resolve(String(i), upload);
    tick(5);
  }
  assert(deleted.length > 0, 'the arrival burst should trigger early reclamation');
  const previous = deleted.length;
  gc.observe(10);
  await gc.resolve('pressure', upload);
  assert(deleted.length > previous && deleted.length - previous <= 2);
  let errors = 0;
  const failed = make({
    remove: async () => {
      throw Error('network');
    },
    onError: () => errors++
  });
  tick(3000);
  await failed.collect('major');
  assert(errors > 0);
  const before = deleted.length;
  await failed.resolve('ok', upload);
  assert.equal(before, deleted.length);
});

test('no delete API evicts only the local handle; expiry and ingestion never require a remote delete', async t => {
  const { gc, upload, tick, remote } = pool(t, { remove: undefined, maxItems: 2 });
  const old = await gc.resolve('one', upload);
  tick(3000);
  assert.equal(await gc.collect(), 0);
  assert.notEqual((await gc.resolve('one', upload)).id, old.id);
  tick(3600001);
  await gc.collect();
  assert.equal(remote.size, 2);
});

test('pin arriving during inventory cancels the pending remote removal', async t => {
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const { gc, upload, tick, deleted, remote } = pool(t, {
    inventory: async () => {
      started.resolve();
      await resume.promise;
      return [...remote.values()];
    }
  });
  const item = await gc.resolve('live', upload);
  tick(2000);
  const sweep = gc.collect('major');
  await started.promise;
  const release = await gc.hold([item.reference]);
  resume.resolve();
  await sweep;
  assert.deepEqual(deleted, []);
  await release();
});

test('emergency ignores stale inventory and protects preparation through dispatch', async t => {
  const { gc, remote, upload, tick, deleted } = pool(t);
  const missing = await gc.resolve('missing', upload);
  remote.delete(missing.id);
  const first = await gc.resolve('preparing', upload);
  gc.reserve(first.reference);
  const second = await gc.resolve('unused', upload);
  tick(2000);
  assert.equal(await gc.collect('emergency'), 1);
  assert.deepEqual(deleted, [second.id]);
  const release = await gc.hold([first.reference]);
  assert.equal(await gc.collect('emergency'), 0);
  await release();
  tick(2000);
  assert.equal(await gc.collect('emergency'), 1);
  assert.deepEqual(deleted, [second.id, first.id]);
});

test('a fresh platform count cancels unnecessary pressure deletes after external cleanup', async t => {
  const { gc, upload, tick, deleted, remote } = pool(t, { maxItems: 4 });
  const old = await gc.resolve('one', upload);
  tick(2000);
  gc.observe(4);
  await gc.resolve('two', upload);
  assert.deepEqual(deleted, []);
  assert(remote.has(old.id));
});

test('late send cannot acquire a handle while remote deletion is in flight', async t => {
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const { gc, upload, tick, make } = pool(t, {
    remove: async () => {
      started.resolve();
      await resume.promise;
    }
  });
  const item = await gc.resolve('one', upload);
  const next = make();
  tick(2000);
  const sweep = gc.collect();
  await started.promise;
  try {
    await assert.rejects(next.hold(['unrelated', item.reference]), /removal/);
    assert.throws(() => next.reserve(item.reference), /removal/);
  } finally {
    resume.resolve();
    await sweep;
  }
});

test('concurrent callers across registrations share a single upload and preserve manual protection', async t => {
  const { gc, make, upload, tick, remote } = pool(t);
  const other = make();
  const [a, b] = await Promise.all([gc.resolve('same', upload), other.resolve('same', upload, true)]);
  assert.equal(a.id, b.id);
  tick(2000);
  assert.equal(await gc.collect('emergency'), 0);
  assert.equal(remote.size, 1);
});

test('a fresh Node process recovers protection and collects only the persisted temporary entry', async t => {
  const { gc, upload, directory, remote } = pool(t);
  const saved = await gc.resolve('saved', upload);
  await gc.resolve('saved', upload, true);
  const disposable = await gc.resolve('disposable', upload);
  gc.close();
  const script = `
    import { MediaGC, shutdownLogger } from 'alemonjs';
    import assert from 'node:assert/strict';
    const [directory, inventory] = process.argv.slice(1);
    const records = JSON.parse(inventory);
    const removed = [];
    const pool = new MediaGC({
      directory, namespace: ['demo', 'bot', 'files'], now: () => 2_000_000,
      owns: r => r.account === 'bot', validUntil: () => 4_600_000, isQuota: () => false,
      inventory: async () => records, remove: async r => removed.push(r.id)
    });
    try {
      assert.equal(await pool.collect('emergency'), 1);
      assert.deepEqual(removed, [records[1].id]);
      assert.equal(await pool.collect('emergency'), 0);
      assert.equal((await pool.resolve('saved', async () => assert.fail('unexpected upload'))).id, records[0].id);
    } finally {
      pool.close();
      await shutdownLogger();
    }
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', script, directory, JSON.stringify([...remote.values()])], {
    cwd: new URL('../', import.meta.url),
    timeout: 15000
  });
  const index = JSON.parse(readFileSync(join(directory, readdirSync(directory)[0]), 'utf8'));
  assert.deepEqual(
    index.entries.map(e => e.resource.id),
    [saved.id]
  );
  assert.notEqual(disposable.id, saved.id);
});

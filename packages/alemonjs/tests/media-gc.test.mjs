import process from 'node:process';
import { URL } from 'node:url';
import test, { after } from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setImmediate, setTimeout } from 'node:timers';
import { MediaGC, mediaGCPolicy, MediaReceiptCache, shutdownLogger } from 'alemonjs';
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

test('minor GC retains hot and leased entries, manual cache hits expire after event release', async t => {
  const { gc, make, remote, upload, tick, deleted, directory } = pool(t);
  const hot = await gc.resolve('hot', upload);
  await gc.resolve('hot', upload);
  await gc.resolve('hot', upload);
  const cold = await gc.resolve('sensitive/file/path', upload);
  const saved = await gc.resolve('saved', upload);
  assert.equal((await gc.resolve('saved', upload, true)).id, saved.id);
  await gc.retainScope('event', saved.reference);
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
  await gc.releaseScope('event');
  gc.close();
  const restored = make();
  assert.equal((await restored.resolve('hot', upload)).id, hot.id);
  tick(7000);
  await restored.collect();
  assert.deepEqual([...remote.keys()], []);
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
  await gc.retainScope('active', results[0].reference);
  t.after(() => gc.releaseScope('active'));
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

test('local cache skips held handles, breaks timestamp ties by insertion order and retries failed uploads', async t => {
  const { gc, upload, deleted } = pool(t, { remove: undefined, maxItems: 3 });
  const first = await gc.resolve('held', upload);
  const release = await gc.hold([first.reference]);
  const second = await gc.resolve('second', upload);
  const third = await gc.resolve('third', upload);
  await assert.rejects(gc.resolve('next', async () => { throw new Error('offline'); }), /offline/);
  const hits = await Promise.all(Array.from({ length: 12 }, () => gc.resolve('next', upload)));
  assert.equal(new Set(hits.map(item => item.id)).size, 1);
  assert.equal((await gc.resolve('held', upload)).id, first.id);
  assert.equal((await gc.resolve('third', upload)).id, third.id);
  assert.notEqual((await gc.resolve('second', upload)).id, second.id);
  assert.deepEqual(deleted, []);
  await release();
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

test('concurrent manual and automatic callers share a single reclaimable upload', async t => {
  const { gc, make, upload, tick, remote } = pool(t);
  const other = make();
  const [a, b] = await Promise.all([gc.resolve('same', upload), other.resolve('same', upload, true)]);
  assert.equal(a.id, b.id);
  tick(2000);
  assert.equal(await gc.collect('emergency'), 1);
  assert.equal(remote.size, 0);
});

test('a fresh Node process collects manual and automatic uploads after release', async t => {
  const { gc, upload, directory, remote } = pool(t);
  const saved = await gc.resolve('saved', upload);
  await gc.resolve('saved', upload, true);
  const disposable = await gc.resolve('disposable', upload);
  gc.close();
  const script = `
    import { createServer } from 'node:http';
import { once } from 'node:events';
import { setImmediate, setTimeout } from 'node:timers';
import { MediaGC, mediaGCPolicy, MediaReceiptCache, shutdownLogger } from 'alemonjs';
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
      assert.equal(await pool.collect('emergency'), 1);
      assert.deepEqual(removed.sort(), records.map(r=>r.id).sort());
      assert.equal(await pool.collect('emergency'), 0);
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
    []
  );
  assert.notEqual(disposable.id, saved.id);
});

test('inventory recovery prioritizes known temporary resources and respects short emergency grace', async t => {
  const { gc, tick, remote, deleted, upload, make } = pool(t, {
    maxItems: 3,
    reconcile: { takeoverHistory: true, lastUsedAt: r => r.last, emergencyGraceMs: 20 }
  });
  const historical = await upload();
  historical.last = 100;
  const manual = await gc.resolve('manual', upload, true);
  const temporary = await gc.resolve('temporary', upload);
  await gc.retainScope('manual', manual.reference);
  const release = await gc.hold([historical.reference]);
  tick(10);
  assert.equal(await gc.collect('emergency'), 0);
  tick(15);
  assert.equal(await gc.collect('emergency'), 1);
  assert.deepEqual(deleted, [temporary.id]);
  await release();
  tick(10000);
  const safe = make({ maxItems: 2, reconcile: { lastUsedAt: r => r.last } });
  assert.equal(await safe.collect('emergency'), 0);
  assert(remote.has(manual.id) && remote.has(historical.id));
  await gc.releaseScope('manual');
  assert.equal(await safe.collect('emergency'), 1);
  assert(!remote.has(manual.id) && remote.has(historical.id));
});

test('emergency refresh discovers a remotely filled pool, retries a different candidate and never replays delivery', async t => {
  const attempts = [];
  const { gc, upload, remote } = pool(t, {
    maxItems: 3,
    reconcile: { takeoverHistory: true, lastUsedAt: r => r.last },
    remove: async r => {
      attempts.push(r.id);
      if (attempts.length === 1) throw Error('rejected');
      remote.delete(r.id);
    }
  });
  await gc.resolve('manual', upload, true);
  const a = await upload(),
    b = await upload();
  a.last = 100;
  b.last = 200;
  let calls = 0;
  const result = await gc.resolve('new', async () => {
    calls++;
    if (remote.size >= 3) throw Error('full');
    return upload();
  });
  assert.equal(calls, 2);
  assert.deepEqual(attempts, [a.id, b.id]);
  assert.equal(remote.size, 3);
  assert(remote.has(result.id));
});

test('lost DELETE response is reconciled before trying a second ID', async t => {
  const attempts = [];
  const { gc, remote, upload } = pool(t, {
    maxItems: 2,
    reconcile: { takeoverHistory: true, lastUsedAt: () => 100 },
    remove: async r => {
      attempts.push(r.id);
      remote.delete(r.id);
      throw Error('connection lost');
    }
  });
  await upload();
  await upload();
  assert.equal(await gc.collect('emergency'), 1);
  assert.equal(attempts.length, 1);
  assert.equal(remote.size, 1);
});

test('bad inventory fails closed even with takeover enabled', async t => {
  const { gc, remote, upload, deleted, make } = pool(t, {
    maxItems: 2,
    reconcile: { takeoverHistory: true, lastUsedAt: () => 100 },
    inventory: async () => [...remote.values(), ...remote.values()]
  });
  await upload();
  assert.equal(await gc.collect('emergency'), 0);
  const foreign = make({
    maxItems: 1,
    reconcile: { takeoverHistory: true, lastUsedAt: () => 100 },
    inventory: async () => [...remote.values()].map(r => ({ ...r, account: 'someone-else' }))
  });
  assert.equal(await foreign.collect('emergency'), 0);
  assert.deepEqual(deleted, []);
});

test('fresh server usage protects history; preflight pressure does not remove it below capacity', async t => {
  const { gc, remote, upload, deleted } = pool(t, { maxItems: 2, reconcile: { takeoverHistory: true, lastUsedAt: r => r.last } });
  const old = await upload();
  old.last = 100;
  await gc.collect('major');
  assert.equal(await gc.collect('emergency'), 0);
  old.last = 999999;
  await upload();
  assert.equal(await gc.collect('emergency'), 0);
  assert.equal(remote.size, 2);
  assert.deepEqual(deleted, []);
});

const storage = { upload: true, delete: true, list: true };

test('automatic policy distinguishes storage from per-message, byte and TTL constraints', async t => {
  assert.equal(mediaGCPolicy().remote, 'off');
  assert.equal(mediaGCPolicy({ ...storage, maxBytes: 500, maxAttachments: 1 }).remote, 'adaptive');
  assert.equal(mediaGCPolicy({ ...storage, maxItems: 1 }).remote, 'pressure');
  for (const fields of [{ unlimitedItems: true }, { maxItems: 0 }, { maxItems: -2 }, { delete: false, maxItems: 1 }, { upload: false }]) {
    assert.equal(mediaGCPolicy({ ...storage, ...fields }).remote, 'off');
  }
  for (const fields of [{ unlimitedItems: true }, { delete: false }, { delete: false, maxItems: 1 }]) {
    let listed = 0;
    const { gc, tick, deleted, upload } = pool(t, {
      capability: { ...storage, ...fields, expiration: { mode: 'fixed', windowSeconds: 5 } },
      inventory: async () => {
        listed++;
        return [];
      },
      reconcile: { lastUsedAt: () => 1 }
    });
    const first = await gc.resolve('A', upload);
    tick(2000);
    assert.equal(await gc.collect('major'), 0);
    assert.deepEqual(await gc.resolve('A', upload), first);
    tick(3100);
    await gc.collect();
    assert.notEqual((await gc.resolve('A', upload)).id, first.id);
    await assert.rejects(
      gc.resolve('B', async () => {
        throw Error('full');
      }),
      /full/
    );
    assert.deepEqual([listed, deleted.length], [0, 0]);
  }
});

test('receipt cache bounds retained handles and expires locally without another upload', async () => {
  const cache = new MediaReceiptCache();
  cache.set('x', { expiresAt: Date.now() + 20 });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(cache.get('x'), undefined);
  for (let i = 0; i < 257; i++) cache.set(String(i), { expiresAt: Date.now() + 60000 });
  assert.equal(cache.get('0'), undefined);
  assert.ok(cache.get('256'));
});

test('HTTP unknown capacity learns only after a verified release and retry, then expires in scope', async t => {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push(req.method);
    if (req.method === 'GET') return res.end(JSON.stringify([...remote.values()]));
    if (req.method === 'DELETE') {
      assert.equal(remote.delete(req.url.slice(1)), true);
      return res.end();
    }
    if (remote.size >= 2) {
      res.statusCode = 400;
      return res.end('full');
    }
    upload().then(resource => res.end(JSON.stringify(resource)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  const { gc, tick, remote, upload, make } = pool(t, {
    capability: storage,
    inventory: async () => (await fetch(base)).json(),
    reconcile: { lastUsedAt: () => undefined },
    remove: async r => {
      assert.ok((await fetch(base + '/' + r.id, { method: 'DELETE' })).ok);
    }
  });
  const put = async () => {
    const response = await fetch(base, { method: 'POST' });
    if (!response.ok) throw Error(await response.text());
    return response.json();
  };
  const held = await gc.resolve('manual', put, true);
  await gc.retainScope('event', held.reference);
  t.after(() => gc.releaseScope('event'));
  await gc.resolve('temp', put);
  tick(5000);
  await gc.collect('major');
  await assert.rejects(
    gc.resolve('bad', async () => {
      throw Error('429');
    }),
    /429/
  );
  assert.deepEqual(calls, ['POST', 'POST']);
  await gc.resolve('third', put);
  assert.deepEqual(calls.splice(2), ['POST', 'GET', 'DELETE', 'POST']);
  assert.equal(gc.policy.maxItems, 2);
  assert.equal(gc.policy.remote, 'pressure');
  assert.equal(make({ namespace: ['demo', 'other', 'files'] }).policy.remote, 'adaptive');
  tick(5000);
  await gc.resolve('fourth', put);
  assert.deepEqual(calls.slice(2), ['GET', 'DELETE', 'POST']);
  assert.ok(remote.has('file-1'));
  tick(600001);
  assert.equal(gc.policy.remote, 'adaptive');
  await gc.collect();
  assert.equal(remote.size, 2);
});

test('failed retries do not learn, unknown capacity never authorizes history takeover', async t => {
  const { gc, upload, remote, tick, deleted } = pool(t, { capability: storage, reconcile: { lastUsedAt: () => 1, takeoverHistory: true } });
  await upload();
  await gc.resolve('temporary', upload);
  tick(4000);
  let attempts = 0;
  await assert.rejects(
    gc.resolve('failed', async () => {
      attempts++;
      throw Error('full');
    }),
    /full/
  );
  assert.equal(attempts, 2);
  assert.equal(gc.policy.remote, 'adaptive');
  assert.deepEqual(deleted, ['file-2']);
  assert.equal(remote.size, 1);
});

test('automatic zero capacity blocks creation and a missing delete callback cannot trigger retries', async t => {
  const { gc, make, upload, remote } = pool(t, { capability: { ...storage, maxItems: 0 } });
  await assert.rejects(gc.resolve('zero', upload), /capacity is zero/);
  assert.equal(remote.size, 0);
  const local = make({ capability: { ...storage, maxItems: 2 }, remove: undefined });
  assert.equal(local.policy.remote, 'off');
  let attempts = 0;
  await assert.rejects(
    local.resolve('A', async () => {
      attempts++;
      throw Error('full');
    }),
    /full/
  );
  assert.equal(attempts, 1);
});

test('without a verified inventory, a quota signal can free a known temporary handle but cannot predict a ceiling', async t => {
  const { gc, tick, deleted, upload } = pool(t, { capability: { ...storage, list: false }, inventory: async () => assert.fail('listing not supported') });
  await gc.resolve('A', upload);
  tick(5000);
  let attempts = 0;
  await gc.resolve('B', async () => {
    if (!attempts++) throw Error('full');
    return upload();
  });
  assert.equal(attempts, 2);
  assert.deepEqual(deleted, ['file-1']);
  assert.equal(gc.policy.remote, 'adaptive');
  assert.equal(gc.policy.maxItems, undefined);
});

const managed = {
  capability: { ...storage, maxItems: 100 },
  reconcile: { takeoverHistory: true, lastUsedAt: r => r.last }
};

test('a confirmed lower quota releases one batch, retries once and expires the learned ceiling', async t => {
  const { gc, remote, deleted, upload, tick } = pool(t, managed);
  for (let i = 0; i < 48; i++) (await upload()).last = 100;
  let calls = 0;
  await gc.resolve('new', async () => {
    calls++;
    if (remote.size >= 48) throw Error('full');
    return upload();
  });
  assert.equal(calls, 2);
  assert.equal(deleted.length, 10);
  assert.equal(gc.policy.maxItems, 48);
  assert.equal(gc.policy.capacity, 43);
  tick(600001);
  assert.equal(gc.policy.maxItems, 100);
});

test('undated history needs a stable observation window and protection survives a batch', async t => {
  const { gc, deleted, upload, tick } = pool(t, { ...managed, reconcile: { ...managed.reconcile, observeUndated: () => true, protectedIds: ['file-1'] } });
  for (let i = 0; i < 100; i++) await upload();
  assert.equal(await gc.collect('emergency'), 0);
  tick(999);
  assert.equal(await gc.collect('emergency'), 0);
  tick(1);
  assert.equal(await gc.collect('emergency'), 10);
  assert(!deleted.includes('file-1'));
});

test('unverified deletion cannot pay for another upload while inventory is unavailable', async t => {
  let offline = false;
  const { gc, remote, upload, tick, deleted } = pool(t, {
    ...managed,
    reconcile: { ...managed.reconcile, unavailable: e => e.message === 'offline' },
    inventory: async () => {
      if (offline) throw Error('offline');
      return [...remote.values()];
    }
  });
  (await upload()).last = 1;
  const active = await gc.resolve('manual', upload, true);
  await gc.retainScope('active', active.reference);
  const temp = await gc.resolve('temp', upload);
  tick(5000);
  offline = true;
  let attempts = 0;
  await assert.rejects(
    gc.resolve('new', async () => {
      attempts++;
      throw Error('full');
    }),
    { code: 'MEDIA_QUOTA_EXCEEDED' }
  );
  assert.equal(attempts, 1);
  offline = false;
  tick(60001);
  await gc.resolve('retry', upload);
  assert.deepEqual(deleted, [temp.id]);
  await gc.releaseScope('active');
});

test('simultaneous quota errors share one rescue and do not learn a capacity from failed retries', async t => {
  const metrics = [];
  const { gc, deleted, upload } = pool(t, { ...managed, onCollection: s => metrics.push(s) });
  for (let i = 0; i < 40; i++) (await upload()).last = 1;
  let calls = 0;
  const fail = async () => {
    calls++;
    throw Error('full');
  };
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => gc.resolve('request' + i, fail)));
  assert.equal(results.filter(r => r.status === 'rejected').length, 8);
  assert.ok(calls >= 6 && calls <= 8 + 5, 'up to eight initial requests and one retry sequence');
  assert.equal(metrics.filter(s => s.mode === 'emergency').length, 1);
  assert.equal(deleted.length, 10);
  assert.equal(gc.policy.maxItems, 100);
});

test('a second Node process sharing the index skips a live send, even after its grace period', async t => {
  const { gc, remote, directory, upload } = pool(t, managed);
  for (let i = 0; i < 100; i++) (await upload()).last = i + 1;
  const release = await gc.hold(['ref-file-1']);
  try {
    execFileSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import {MediaGC,shutdownLogger} from 'alemonjs';
      import assert from 'node:assert/strict';
      const data=JSON.parse(process.argv[2]);
      const deleted=[];
      const pool=new MediaGC({
        directory:process.argv[1],namespace:['demo','bot','files'],now:()=>2000000,
        capability:{upload:true,delete:true,list:true,maxItems:100},
        reconcile:{takeoverHistory:true,lastUsedAt:r=>r.last},
        owns:r=>r.account==='bot', validUntil:()=>6000000,isQuota:()=>false,
        inventory:async()=>data,remove:async r=>{deleted.push(r.id)}
      });
      assert.equal(await pool.collect('emergency'),10);
      assert(!deleted.includes('file-1'));
      pool.close();
      await shutdownLogger();
    `,
        directory,
        JSON.stringify([...remote.values()])
      ],
      { cwd: new URL('..', import.meta.url), timeout: 15000 }
    );
  } finally {
    await release();
  }
});

test('a stale inventory after successful deletes blocks another destructive batch', async t => {
  let deletes = 0;
  const { gc, upload } = pool(t, {
    ...managed,
    remove: async () => {
      deletes++;
    }
  });
  for (let i = 0; i < 100; i++) (await upload()).last = 1;
  assert.equal(await gc.collect('emergency'), 10);
  assert.equal(await gc.collect('emergency'), 0);
  assert.equal(deletes, 10);
});

test('429 stops a batch and prevents repeated deletion until its cooldown expires', async t => {
  let calls = 0;
  const { gc, upload, tick } = pool(t, {
    ...managed,
    reconcile: { ...managed.reconcile, rateLimited: () => true },
    remove: async () => {
      calls++;
      throw Error('rate limited');
    }
  });
  for (let i = 0; i < 100; i++) (await upload()).last = 1;
  await gc.collect('emergency');
  await gc.collect('emergency');
  assert.equal(calls, 1);
  tick(30001);
  await gc.collect('emergency');
  assert.equal(calls, 2);
});

test('managed pressure keeps the original low watermark across bounded batches', async t => {
  for (const [used, goal] of [
    [50, 45],
    [60, 40],
    [70, 35],
    [80, 30],
    [90, 30],
    [98, 30]
  ]) {
    const { gc, remote, upload } = pool(t, managed);
    for (let i = 0; i < used; i++) (await upload()).last = 1;
    await gc.resolve('next', upload);
    for (let i = 0; i < 12 && remote.size > goal; i++) await gc.collect();
    assert.equal(remote.size, goal);
  }
});

test('delayed quota release uses a single probe, without deleting a second batch', async t => {
  const { gc, deleted, upload } = pool(t, managed);
  for (let i = 0; i < 90; i++) (await upload()).last = 1;
  let probes = 0;
  const results = await Promise.all(
    Array.from({ length: 8 }, (_, i) =>
      gc.resolve(String(i), async () => {
        if (++probes <= 3) throw Error('full');
        return upload();
      })
    )
  );
  assert.equal(results.length, 8);
  assert.equal(deleted.length, 10);
  assert.equal(probes, 11);
});

test('a single reclaimable slot below a newly observed limit stays reserved, without retry fanout', async t => {
  const { gc, remote, upload, deleted } = pool(t, managed);
  for (let i = 0; i < 45; i++) (await upload()).last = i ? 1_000_000 : 1;
  let calls = 0;
  const outcomes = await Promise.allSettled(
    Array.from({ length: 8 }, (_, i) =>
      gc.resolve(String(i), async () => {
        calls++;
        if (remote.size >= 45) throw Error('full');
        return upload();
      })
    )
  );
  assert.equal(deleted.length, 1);
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 0);
  assert.ok(calls <= 8);
});

test('a slow batch bounds parallel DELETEs and never retries a stale handle', async t => {
  let active = 0,
    peak = 0;
  const removed = new Set();
  const { gc, upload } = pool(t, {
    ...managed,
    remove: async r => {
      assert(!removed.has(r.id));
      removed.add(r.id);
      peak = Math.max(peak, ++active);
      await new Promise(done => setTimeout(done, 3));
      active--;
    }
  });
  for (let i = 0; i < 100; i++) (await upload()).last = 1;
  assert.equal(await gc.collect('emergency'), 10);
  assert.ok(peak >= 2 && peak <= 3);
  assert.equal(await gc.collect('emergency'), 0);
  assert.equal(removed.size, 10);
});

const indexFile = directory =>
  join(
    directory,
    readdirSync(directory).find(name => name.endsWith('.json'))
  );

const leaseFile = directory => indexFile(directory).replace(/\.json$/, '.leases');
const readLeases = directory => JSON.parse(readFileSync(leaseFile(directory), 'utf8')).leases[process.pid];

test('corrupt cache is quarantined and rebuilt without losing a separate active event lease', async t => {
  const { gc, upload, directory, deleted, tick, make, remote } = pool(t, managed);
  const image = await gc.resolve('manual', upload, true);
  remote.get(image.id).last = 1;
  await gc.retainScope('owner', image.reference);
  tick(700000);
  const file = indexFile(directory);
  writeFileSync(file, '{');
  const restarted = make();
  await assert.rejects(
    restarted.resolve('quota', async () => {
      throw Error('full');
    }),
    /full/
  );
  assert.deepEqual(deleted, []);
  assert.equal(readFileSync(file + '.backup', 'utf8'), '{');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).entries[0].resource.id, image.id);
  assert.deepEqual(readLeases(directory), [image.reference]);
  await gc.releaseScope('owner');
  tick(2000);
  await restarted.resolve('new', upload);
});

test('v1 pins migrate once to a bounded grace, explicit IDs remain protected across restarts', async t => {
  const { gc, make, directory, upload, tick, remote, deleted } = pool(t, { ...managed, reconcile: { ...managed.reconcile, protectedIds: ['file-3'] } });
  for (let i = 0; i < 100; i++) (await upload()).last = 1;
  await gc.touch('ref-file-1');
  const file = indexFile(directory);
  const old = JSON.parse(readFileSync(file, 'utf8'));
  old.version = 1;
  old.entries[0].protected = true;
  rmSync(leaseFile(directory));
  writeFileSync(file, JSON.stringify(old));
  writeFileSync(file + '.pins', JSON.stringify(['ref-file-2']));
  await make().collect('emergency');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 2);
  assert.equal(JSON.parse(readFileSync(file + '.backup', 'utf8')).version, 1);
  assert.ok(!deleted.some(id => ['file-1', 'file-2', 'file-3'].includes(id)));
  const grace = () => JSON.parse(readFileSync(leaseFile(directory), 'utf8')).grace;
  assert.equal(grace()['ref-file-1'], 87400000);
  assert.equal(grace()['ref-file-2'], 87400000);
  tick(43200000);
  await make().touch('ref-file-3');
  assert.equal(grace()['ref-file-1'], 87400000);
  tick(43200001);
  while (remote.size < 100) (await upload()).last = 1;
  await make().collect('emergency');
  assert.ok(deleted.includes('file-1') && deleted.includes('file-2'));
  assert.ok(!deleted.includes('file-3'));
  assert.deepEqual(grace(), {});
});

test('a separate process respects preparation leases before hold and rejects a late hold after deletion', async t => {
  const { gc, upload, directory, remote, tick } = pool(t, { ...managed, graceMs: 30000 });
  const reserved = await gc.resolve('first', upload);
  const other = await gc.resolve('second', upload);
  await gc.reserve(reserved.reference);
  const script = `
    import {MediaGC,shutdownLogger} from 'alemonjs';
    import assert from 'node:assert/strict';
    const data=JSON.parse(process.argv[2]), deleted=[];
    const gc=new MediaGC({
      directory:process.argv[1], namespace:['demo','bot','files'], now:()=>1008000,
      capability:{upload:true,delete:true,list:true,maxItems:100},
      reconcile:{takeoverHistory:true,lastUsedAt:r=>r.last,emergencyGraceMs:5000},
      owns:r=>r.account==='bot',validUntil:()=>6000000,isQuota:e=>e.message==='full',
      inventory:async()=>data.filter(r=>!deleted.includes(r.id)), remove:async r=>deleted.push(r.id)
    });
    let attempt=0;
    await assert.rejects(gc.resolve('third',async()=>{
      if (!attempt++) throw Error('full');
      return {account:'bot', id:'three',reference:'ref-three'};
    }),{code:'MEDIA_QUOTA_EXCEEDED'});
    assert.equal(attempt,1);
    assert.deepEqual(deleted,['file-2']);
    gc.close();
    await shutdownLogger();
  `;
  execFileSync(process.execPath, ['--input-type=module', '-e', script, directory, JSON.stringify([...remote.values()])], {
    cwd: new URL('..', import.meta.url),
    timeout: 15000
  });
  tick(8000);
  await assert.rejects(gc.hold([other.reference]), /removed before dispatch/);
  await assert.rejects(gc.reserve(other.reference), /removed before dispatch/);
  const release = await gc.hold([reserved.reference]);
  assert.deepEqual(readLeases(directory), [reserved.reference]);
  await release();
  assert.equal(readLeases(directory), undefined);
});

test('failed releases drop exactly one count, retry persistence and preserve concurrent holds', async t => {
  const { gc, directory, upload, tick, deleted } = pool(t, { ...managed, idleMs: 600000 });
  const image = await gc.resolve('one', upload);
  const release = await gc.hold([image.reference]);
  const other = await gc.hold([image.reference]);
  const file = leaseFile(directory);
  const valid = readFileSync(file);
  writeFileSync(file, '{"version":99}');
  await Promise.all([release(), release()]);
  writeFileSync(file, valid);
  await release();
  tick(700000);
  assert.equal(await gc.collect('major'), 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).leases[process.pid], [image.reference]);
  const latest = readFileSync(file);
  writeFileSync(file, '{"version":2}');
  await other();
  writeFileSync(file, latest);
  for (let i = 0; i < 60 && readLeases(directory); i++) await new Promise(done => setTimeout(done, 50));
  assert.equal(readLeases(directory), undefined);
  tick(700000);
  assert.equal(await gc.collect('major'), 1);
  assert.deepEqual(deleted, [image.id]);
});

test('manual and automatic sources share one lease per event, independent of simultaneous sends', async t => {
  const { gc, upload, tick, deleted, directory } = pool(t, managed);
  const resource = await gc.resolve('source', upload, true);
  assert.equal((await gc.resolve('source', upload)).id, resource.id);
  await Promise.all(['first', 'first', 'second'].map(id => gc.retainScope(id, resource.reference)));
  const release = await gc.hold([resource.reference]);
  tick(600001);
  assert.equal(await gc.collect('major'), 0);
  assert.equal(await gc.releaseScope('first'), true);
  assert.equal(await gc.releaseScope('first'), false);
  assert.equal(await gc.renewScope('first'), false);
  assert.equal(await gc.renewScope('second'), true);
  assert.equal(await gc.collect('major'), 0);
  await gc.releaseScope('second');
  assert.equal(await gc.collect('major'), 0);
  await release();
  assert.equal(readLeases(directory), undefined);
  tick(600001);
  assert.equal(await gc.collect('major'), 1);
  assert.deepEqual(deleted, [resource.id]);
  await assert.rejects(gc.touch(resource.reference), e => e.code === 'MEDIA_EXPIRED');
});

test('a damaged lease ledger stops admission and deletion across restarts, permits hits and recovers automatically', async t => {
  const { gc, make, upload, tick, deleted, directory } = pool(t, managed);
  await gc.resolve('first', upload, true);
  tick(40000);
  const file = leaseFile(directory);
  writeFileSync(file, '{');
  assert.equal(await gc.collect('major'), 0);
  assert.equal(readFileSync(file + '.backup', 'utf8'), '{');
  assert.equal((await gc.resolve('first', upload)).id, 'file-1');
  await assert.rejects(gc.resolve('second', upload), { code: 'MEDIA_QUOTA_EXCEEDED' });
  tick(299999);
  assert.equal(await make().collect('major'), 0);
  assert.deepEqual(deleted, []);
  tick(2);
  assert.equal(await make().collect('major'), 1);
  assert.equal((await make().resolve('second', upload)).id, 'file-2');
});

test('unknown index versions are not overwritten; restored metadata resumes normal GC', async t => {
  const { gc, upload, tick, deleted, directory } = pool(t, managed);
  await gc.resolve('first', upload, true);
  const file = indexFile(directory);
  const valid = readFileSync(file, 'utf8');
  const future = JSON.stringify({ ...JSON.parse(valid), version: 55 });
  writeFileSync(file, future);
  tick(600000);
  await assert.rejects(gc.collect('major'), /version/);
  assert.equal(readFileSync(file, 'utf8'), future);
  assert.deepEqual(deleted, []);
  writeFileSync(file, valid);
  assert.equal(await gc.collect('major'), 1);
});

test('a transient empty inventory is verified before dropping reusable cache entries', async t => {
  const { gc, make, upload, remote } = pool(t, managed);
  const image = await gc.resolve('one', upload, true);
  let reads = 0;
  const other = make({ inventory: async () => (++reads === 1 ? [] : [...remote.values()]) });
  assert.equal((await other.resolve('one', async () => assert.fail('unexpected upload'))).id, image.id);
  assert.equal(reads, 2);
});

test('capacity wait wakes on another event release without waiting on its own handles', async t => {
  const attempted = Promise.withResolvers();
  let tries = 0;
  const { gc, upload, tick, remote, deleted } = pool(t, { ...managed, capacityWaitMs: 1500 });
  const held = await gc.resolve('held', upload, true);
  await gc.retainScope('owner', held.reference);
  tick(10000);
  const create = async () => {
    if (remote.size) {
      if (++tries === 2) attempted.resolve();
      throw Error('full');
    }
    return upload();
  };
  const start = performance.now();
  await assert.rejects(gc.resolve('self', create, true, undefined, 'owner'), /full/);
  assert(performance.now() - start < 1200);
  tick(2000);
  const result = gc.resolve('waiting', create, false, undefined, 'consumer');
  await attempted.promise;
  await new Promise(done => setTimeout(done, 50));
  await gc.releaseScope('owner');
  assert.equal((await result).id, 'file-2');
  assert.deepEqual(deleted, [held.id]);
});

test('mutually blocked events time out without holding upload slots or deleting leased images', async t => {
  const { gc, upload, deleted, tick } = pool(t, { ...managed, capacityWaitMs: 120 });
  const first = await gc.resolve('first', upload, true);
  const second = await gc.resolve('second', upload, true);
  await gc.retainScope('a', first.reference);
  await gc.retainScope('b', second.reference);
  tick(60000);
  const start = performance.now();
  const results = await Promise.allSettled(
    ['a', 'b'].map(id =>
      gc.resolve(
        id,
        async () => {
          throw Error('full');
        },
        false,
        undefined,
        id
      )
    )
  );
  assert(results.every(r => r.status === 'rejected' && r.reason.message === 'full'));
  assert(performance.now() - start < 1500);
  assert.deepEqual(deleted, []);
  await Promise.all(['a', 'b'].map(id => gc.releaseScope(id)));
  tick(5000);
  assert.equal(await gc.collect('major'), 2);
  assert.deepEqual(deleted.sort(), [first.id, second.id]);
});

test('a pool of 90 previously hot manual images cannot permanently exhaust quota', async t => {
  const { gc, upload, tick, deleted, remote } = pool(t, { ...managed, idleMs: 600000, graceMs: 30000 });
  for (let i = 0; i < 90; i++) {
    const key = 'hot' + i;
    await gc.resolve(key, upload, true);
    await gc.resolve(key, upload);
    await gc.resolve(key, upload);
  }
  assert.equal(remote.size, 90);
  tick(29999);
  assert.equal(await gc.collect('emergency'), 0);
  tick(2);
  const result = await gc.resolve('next', async () => {
    if (remote.size >= 90) throw Error('full');
    return upload();
  });
  assert(remote.has(result.id));
  assert.equal(deleted.length, 10);
});

test('four processes share event leases and only the crashed owner becomes collectible', { timeout: 20000 }, async t => {
  const { gc, upload, remote, directory, deleted } = pool(t, managed);
  for (let i = 1; i <= 100; i++) (await upload()).last = i;
  const code = `
    import { MediaGC } from 'alemonjs';
    const gc=new MediaGC({directory: process.argv[1],namespace:['demo','bot','files'],maxItems:100,
      capability:{upload:true,delete:true,list:true,maxItems:100},reconcile:{takeoverHistory:true,lastUsedAt:r=>r.last},
      now:()=>1000000,owns:r=>r.account==='bot',validUntil:()=>4600000,isQuota:()=>false,
      inventory:async()=>[],remove:async()=>{}});
    process.on('message',()=>{});
    await gc.retainScope('e'+process.pid,process.argv[2]);
    process.send('ready');
  `;
  const workers = [1, 2, 3].map(n =>
    spawn(process.execPath, ['--input-type=module', '-e', code, directory, 'ref-file-' + n], {
      cwd: new URL('..', import.meta.url),
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    })
  );
  const exits = workers.map(child => once(child, 'exit'));
  try {
    await Promise.all(
      workers.map((child, i) =>
        Promise.race([
          once(child, 'message'),
          exits[i].then(() => {
            throw Error('worker exited before lease');
          })
        ])
      )
    );
    await assert.rejects(gc.delete(remote.get('file-1')), { code: 'MEDIA_BUSY' });
    assert.equal(deleted.length, 0);
    assert.equal(await gc.collect('emergency'), 10);
    for (let n = 1; n <= 3; n++) assert(remote.has('file-' + n));
    workers[0].kill('SIGKILL');
    await exits[0];
    while (remote.size < 100) (await upload()).last = 500;
    await gc.collect('emergency');
    assert(deleted.includes('file-1'));
    assert(remote.has('file-2') && remote.has('file-3'));
  } finally {
    for (const child of workers) if (child.exitCode === null && !child.signalCode) child.kill();
    await Promise.allSettled(exits);
  }
});

test('a standalone legacy pin file survives index loss with one migration deadline', async t => {
  const { gc, make, directory, upload, tick, remote, deleted } = pool(t, managed);
  for (let i = 0; i < 100; i++) (await upload()).last = 1;
  await gc.touch('ref-file-1');
  const file = indexFile(directory);
  rmSync(leaseFile(directory));
  rmSync(file);
  writeFileSync(file + '.pins', JSON.stringify(['ref-file-1']));
  await make().collect('emergency');
  assert(!deleted.includes('file-1'));
  tick(86400001);
  while (remote.size < 100) (await upload()).last = 2;
  await make().collect('emergency');
  assert(deleted.includes('file-1'));
});

test('lost event releases expire after the last renewal, without dropping an overlapping send', async t => {
  const { gc, upload, directory } = pool(t, managed);
  const r = await gc.resolve('renewable', upload, true);
  const set = globalThis.setTimeout;
  let expire,
    refreshes = 0;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => {
    if (ms !== 300000) return set(fn, ms, ...args);
    const timer = set(fn, ms, ...args);
    const refresh = timer.refresh.bind(timer);
    timer.refresh = () => {
      refreshes++;
      return refresh();
    };
    expire = () => {
      clearTimeout(timer);
      fn();
    };
    return timer;
  });
  await gc.retainScope('live', r.reference);
  const first = refreshes;
  assert.equal(await gc.renewScope('live'), true);
  assert.equal(refreshes, first + 1);
  const drop = await gc.hold([r.reference]);
  expire();
  assert.equal(await gc.renewScope('live'), false);
  assert.deepEqual(readLeases(directory), [r.reference]);
  await drop();
  assert.equal(readLeases(directory), undefined);
});

test('fixed ten percent reserve rounds up without disabling single-slot stores', () => {
  for (const [limit, capacity] of [
    [1, 1],
    [2, 1],
    [9, 8],
    [11, 9],
    [50, 45],
    [100, 90],
    [500, 450],
    [1000, 900]
  ]) {
    assert.equal(mediaGCPolicy({ ...storage, maxItems: limit }).capacity, capacity);
  }
});

test('four Node processes contend for slot 90, then recover after a crash and inventory reconciliation', { timeout: 20000 }, async t => {
  const { gc, make, remote, upload, directory, tick } = pool(t, {
    ...managed,
    capacityWaitMs: 80,
    reconcile: { ...managed.reconcile, takeoverHistory: false }
  });
  for (let i = 0; i < 89; i++) (await upload()).last = 1000000;
  const script = `
    import {MediaGC} from 'alemonjs';
    import {once} from 'node:events';
    const gc=new MediaGC({directory:process.argv[1],namespace:['demo','bot','files'],capacityWaitMs:150,
      capability:{upload:true,delete:true,list:true,maxItems:100},reconcile:{takeoverHistory:false,lastUsedAt:r=>r.last},
      inventory:async()=>JSON.parse(process.argv[2]),now:()=>1000000,owns:r=>r.account==='bot',validUntil:()=>4600000,
      isQuota:()=>false, remove:async()=>{throw Error('unexpected deletion')}});
    process.send('ready');
    await once(process,'message');
    try{
      await gc.resolve('worker'+process.pid,async()=>{
        process.send('reserved');
        await once(process,'message');
        throw Error('unexpected resume');
      });
    }catch(e){process.send(e.code??e.message);}
  `;
  const workers = Array.from({ length: 4 }, () =>
    spawn(process.execPath, ['--input-type=module', '-e', script, directory, JSON.stringify([...remote.values()])], {
      cwd: new URL('..', import.meta.url),
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    })
  );
  const exits = workers.map(child => once(child, 'exit'));
  const next = () =>
    Promise.all(
      workers.map((w, i) =>
        Promise.race([
          once(w, 'message').then(([value]) => value),
          exits[i].then(() => {
            throw Error('early worker exit');
          })
        ])
      )
    );
  try {
    assert.deepEqual(await next(), Array(4).fill('ready'));
    const pending = next();
    workers.forEach(w => w.send('start'));
    const outcomes = await pending;
    assert.equal(outcomes.filter(x => x === 'reserved').length, 1);
    assert.equal(outcomes.filter(x => x === 'MEDIA_QUOTA_EXCEEDED').length, 3);
    const winner = outcomes.indexOf('reserved');
    workers[winner].kill('SIGKILL');
    await exits[winner];
    await assert.rejects(gc.resolve('uncertain', upload), { code: 'MEDIA_QUOTA_EXCEEDED' });
    assert.equal(remote.size, 89);
    tick(30001);
    await make().resolve('replacement', upload);
    assert.equal(remote.size, 90);
    assert.deepEqual(JSON.parse(readFileSync(leaseFile(directory), 'utf8')).capacity.tickets, []);
  } finally {
    workers.forEach(w => {
      if (w.exitCode === null && !w.signalCode) w.kill();
    });
    await Promise.allSettled(exits);
  }
});

test('definite rejection refunds a ticket, ambiguous completion requires a fresh inventory after quarantine', async t => {
  const { gc, upload, remote, tick, make } = pool(t, {
    ...managed,
    reconcile: { ...managed.reconcile, takeoverHistory: false, rejected: e => e.message === 'rejected' }
  });
  for (let i = 0; i < 89; i++) (await upload()).last = 1000000;
  await assert.rejects(
    gc.resolve('bad', async () => {
      throw Error('rejected');
    }),
    /rejected/
  );
  await assert.rejects(
    gc.resolve('timeout', async () => {
      throw Error('timeout');
    }),
    /timeout/
  );
  await assert.rejects(make().resolve('cannot-reuse', upload), { code: 'MEDIA_QUOTA_EXCEEDED' });
  assert.equal(remote.size, 89);
  tick(30001);
  await upload(); // the timed-out upload actually completed
  await assert.rejects(make().resolve('still-full', upload), { code: 'MEDIA_QUOTA_EXCEEDED' });
  assert.equal(remote.size, 90);
  remote.delete('file-90');
  await assert.rejects(gc.resolve('first-miss', upload), { code: 'MEDIA_QUOTA_EXCEEDED' });
  tick(300001);
  await gc.resolve('released', upload);
  assert.equal(remote.size, 90);
});

test('successful DELETE without inventory convergence never unlocks an upload, including after restart', async t => {
  const pending = new Set();
  const { gc, make, upload, remote } = pool(t, {
    ...managed,
    capacityWaitMs: 100,
    remove: async r => {
      assert(!pending.has(r.id));
      pending.add(r.id);
    }
  });
  for (let i = 0; i < 90; i++) (await upload()).last = 1;
  let calls = 0;
  const create = async () => {
    calls++;
    return upload();
  };
  for (const instance of [gc, make()]) await assert.rejects(instance.resolve('waiting', create), { code: 'MEDIA_QUOTA_EXCEEDED' });
  assert.equal(calls, 0);
  assert.equal(pending.size, 10);
  for (const id of pending) remote.delete(id);
  await make().resolve('after', create);
  assert.equal(calls, 1);
  assert(remote.size <= 90);
});

test('unverified cold inventory fails closed, recovers and a warm cache bypasses a full pool', async t => {
  let offline = true;
  const { gc, remote, upload, tick } = pool(t, {
    ...managed,
    inventory: async () => {
      if (offline) throw Error('offline');
      return [...remote.values()];
    }
  });
  await assert.rejects(gc.resolve('cold', upload), { code: 'MEDIA_QUOTA_EXCEEDED' });
  assert.equal(remote.size, 0);
  offline = false;
  tick(2000);
  for (let i = 0; i < 89; i++) (await upload()).last = 1002000;
  const cached = await gc.resolve('last', upload, true);
  await assert.rejects(gc.resolve('overflow', upload), { code: 'MEDIA_QUOTA_EXCEEDED' });
  assert.deepEqual(await gc.resolve('last', upload), cached);
  assert.equal(remote.size, 90);
});

test('dynamic upload concurrency scales down with occupied inventory while leaving the reserve intact', async t => {
  for (const [occupied, limit] of [
    [0, 8],
    [60, 6],
    [70, 4],
    [80, 2]
  ]) {
    const { gc, upload, remote } = pool(t, { ...managed, reconcile: { ...managed.reconcile, takeoverHistory: false } });
    for (let i = 0; i < occupied; i++) (await upload()).last = 1;
    let active = 0,
      peak = 0;
    const gate = Promise.withResolvers();
    const batch = Promise.all(
      Array.from({ length: 8 }, (_, n) =>
        gc.resolve('key' + n, async () => {
          active++;
          peak = Math.max(peak, active);
          if (active === limit) gate.resolve();
          await gate.promise;
          active--;
          return upload();
        })
      )
    );
    const timer = setTimeout(() => gate.resolve(), 1500);
    try {
      await batch;
      assert.equal(peak, limit);
      assert.equal(remote.size, occupied + 8);
    } finally {
      clearTimeout(timer);
    }
  }
});

test('80 percent pressure uses emergency grace even before a platform quota error', async t => {
  const { gc, upload, deleted, tick } = pool(t, { ...managed, graceMs: 30000, idleMs: 600000, reconcile: { ...managed.reconcile, emergencyGraceMs: 5000 } });
  for (let i = 0; i < 80; i++) await gc.resolve('manual-' + i, upload, true);
  tick(4999);
  assert.equal(await gc.collect(), 0);
  tick(2);
  assert.equal(await gc.collect(), 10);
  assert.equal(deleted.length, 10);
});

test('local statistics distinguish shared transfers, successful hits, platform quota and local refusal', async t => {
  const { gc, make, upload, remote } = pool(t, { ...managed, reconcile: { ...managed.reconcile, takeoverHistory: false } });
  for (let i = 0; i < 88; i++) (await upload()).last = 1000000;
  const release = Promise.withResolvers(),
    started = Promise.withResolvers();
  const first = gc.resolve('private-source', async () => {
    started.resolve();
    await release.promise;
    return upload();
  });
  await started.promise;
  const joined = gc.resolve('private-source', upload);
  await gc.touch('barrier');
  release.resolve();
  await Promise.all([first, joined]);
  await gc.resolve('private-source', upload);
  const snapshot = gc.stats();
  assert.deepEqual([snapshot.requests, snapshot.cacheHits, snapshot.joined, snapshot.uploads], [3, 1, 1, 1]);
  assert.equal(snapshot.reuseRate, 2 / 3);
  assert.equal(snapshot.pending, 0);
  assert(!JSON.stringify(snapshot).includes('private-source'));
  assert.deepEqual(snapshot, make().stats());
  snapshot.requests = 0;
  assert.equal(gc.stats().requests, 3);
  await assert.rejects(
    gc.resolve('refused', async () => {
      throw Error('full');
    }),
    /full/
  );
  assert.equal(gc.stats().platformQuotaErrors, 1);
  await upload();
  await assert.rejects(make().resolve('overflow', upload), { code: 'MEDIA_QUOTA_EXCEEDED' });
  assert.equal(gc.stats().capacityRejected, 1);
  assert.equal(remote.size, 90);
});

test('available capacity can fund an upload before delete confirmation without extra listings', async t => {
  let lists = 0;
  const { gc, upload, remote, deleted } = pool(t, {
    ...managed,
    inventory: async () => {
      lists++;
      return [...remote.values()];
    }
  });
  for (let i = 0; i < 60; i++) (await upload()).last = 1;
  await gc.resolve('headroom', upload);
  assert.equal(deleted.length, 10);
  assert.equal(lists, 2, 'startup and pre-delete check, no immediate post-delete read');
  assert.equal(gc.stats().skippedChecks, 1);
  assert.equal(gc.stats().lists, lists);
  assert.equal(gc.stats().deleted, 10);
  assert.equal(gc.stats().collectionBatches, 1);
  assert.equal(remote.size, 51);
});

test('manual references owned by the parent event never make an automatic send wait on itself', async t => {
  const { gc, upload } = pool(t, { ...managed, capacityWaitMs: 1500 });
  for (let i = 0; i < 90; i++) (await upload()).last = 1000000;
  await gc.retainScope('manual', 'ref-file-1');
  await assert.rejects(gc.resolve('automatic', upload, false, undefined, 'operation', 'manual'), { code: 'MEDIA_QUOTA_EXCEEDED' });
  assert.equal(gc.stats().capacityWaits, 0);
  await gc.releaseScope('manual');
});

test('partial snapshots retain the original key across restarts and release only stable unleased misses', async t => {
  const { gc, make, upload, tick, remote } = pool(t, { ...managed, capacityWaitMs: 0, reconcile: { ...managed.reconcile, takeoverHistory: false } });
  for (let i = 0; i < 89; i++) (await upload()).last = 1000000;
  const a = await gc.resolve('same', upload, true);
  await gc.retainScope('owner', a.reference);
  await gc.collect('emergency');
  remote.delete(a.id);
  for (const wait of [1000, 30000, 60000, 120000, 600000]) {
    tick(wait);
    const other = make();
    await other.collect('emergency');
    await assert.rejects(other.resolve('same', upload, false, undefined, 'owner'), { code: 'MEDIA_QUOTA_EXCEEDED' });
    assert.equal(other.stats().estimatedUsed, 90);
    assert.equal(other.stats().missingItems, 1);
    await assert.rejects(other.resolve('extra', upload, false, undefined, 'owner'), { code: 'MEDIA_QUOTA_EXCEEDED' });
  }
  remote.set(a.id, a);
  assert.equal((await make().resolve('same', upload)).id, a.id);
  await gc.releaseScope('owner');
  remote.delete(a.id);
  await assert.rejects(make().resolve('same', upload), { code: 'MEDIA_QUOTA_EXCEEDED' });
  await make().collect('emergency');
  tick(299999);
  await assert.rejects(make().resolve('same', upload), { code: 'MEDIA_QUOTA_EXCEEDED' });
  tick(2);
  const b = await make().resolve('same', upload);
  assert.notEqual(b.id, a.id);
  assert.equal(remote.size, 90);
});

test('a late inventory cannot resurrect acknowledged deletes, even after absence and restart', async t => {
  const { gc, make, upload, tick, remote, deleted } = pool(t, managed);
  for (let i = 0; i < 90; i++) (await upload()).last = 1;
  const victim = remote.get('file-1');
  await gc.delete(victim);
  tick(300001);
  await assert.rejects(make().hold([victim.reference]), /removed before dispatch/);
  await make().collect('emergency');
  remote.set(victim.id, victim);
  tick(600001);
  const other = make();
  await other.collect('emergency');
  tick(600001);
  await other.collect('emergency');
  assert.equal(deleted.filter(id => id === victim.id).length, 1);
  await assert.rejects(other.hold([victim.reference]), /removed before dispatch/);
  await other.delete(victim);
  assert.equal(deleted.filter(id => id === victim.id).length, 1);
});

test('manual deletion checks identity and all owners, serializes with GC and concurrent callers', { timeout: 5000 }, async t => {
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers();
  let calls = 0;
  const { gc, make, upload, tick, remote } = pool(t, {
    ...managed,
    remove: async r => {
      calls++;
      started.resolve();
      await resume.promise;
      remote.delete(r.id);
    }
  });
  const a = await gc.resolve('manual', upload, true);
  const other = make();
  await gc.retainScope('event', a.reference);
  const drop = await gc.hold([a.reference]);
  await assert.rejects(other.delete(a), { code: 'MEDIA_BUSY' });
  await gc.releaseScope('event');
  await assert.rejects(other.delete(a), { code: 'MEDIA_BUSY' });
  await drop();
  await assert.rejects(other.delete({ ...a, reference: 'wrong' }), { code: 'MEDIA_SCOPE_MISMATCH' });
  assert.equal(calls, 0);
  const deleting = other.delete(a);
  await started.promise;
  await assert.rejects(gc.hold([a.reference]), /removal in progress/);
  tick(30000);
  const race = Promise.all([gc.collect('major'), gc.delete(a)]);
  resume.resolve();
  await Promise.all([race, deleting]);
  assert.equal(calls, 1);
  assert.equal(remote.size, 0);
  assert.notEqual((await gc.resolve('manual', upload)).id, a.id);
});

test('a failed manual delete does not leak a removal lock or invalidate a live cache entry', async t => {
  let attempts = 0;
  const { gc, upload, remote } = pool(t, {
    ...managed,
    remove: async r => {
      if (!attempts++) throw Error('offline');
      remote.delete(r.id);
    }
  });
  const a = await gc.resolve('same', upload, true);
  await assert.rejects(gc.delete(a), /offline/);
  assert.equal((await gc.resolve('same', upload)).id, a.id);
  const drop = await gc.hold([a.reference]);
  await drop();
  await gc.delete(a);
  assert.equal(attempts, 2);
  assert.equal(remote.size, 0);
});

test('a slow cold inventory is verified once and leaves a bounded high-pressure wave', async t => {
  const batches = [];
  let active = 0,
    peak = 0,
    calls = 0;
  const { gc, remote, upload } = pool(t, {
    ...managed,
    onCollection: s => batches.push(s),
    inventory: async () => {
      calls++;
      await new Promise(done => setTimeout(done, 1050));
      return [...remote.values()];
    },
    remove: async r => {
      peak = Math.max(peak, ++active);
      await new Promise(done => setTimeout(done, 6));
      remote.delete(r.id);
      active--;
    }
  });
  for (let i = 0; i < 100; i++) (await upload()).last = i + 1;
  assert.equal(await gc.collect(), 10);
  assert.equal(calls, 1);
  assert.equal(peak, 3);
  const b = batches[0];
  assert.equal(b.reason, 'pressure');
  assert.equal(b.inventoryChecks, 1);
  assert(b.inventoryMs >= 1000 && b.deleteWallMs >= 15);
  assert.deepEqual([b.waves, b.peakConcurrency, b.failed], [4, 3, 0]);
  const stats = gc.stats();
  assert.equal(stats.collectionReasons.pressure, 1);
  assert(stats.deleteMs > stats.deleteWallMs && stats.meanDeleteMs > 0);
  stats.collectionReasons.pressure = 0;
  assert.equal(gc.stats().collectionReasons.pressure, 1);
});

test('an in-flight wave protects completed siblings and waits for 429 before launching more', async t => {
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const seen = [];
  const { gc, remote, upload } = pool(t, {
    ...managed,
    reconcile: { ...managed.reconcile, rateLimited: e => e.message === '429' },
    remove: async r => {
      seen.push(r.reference);
      const n = seen.length;
      if (n === 4) {
        started.resolve();
        await resume.promise;
        throw Error('429');
      }
      remote.delete(r.id);
    }
  });
  for (let i = 0; i < 100; i++) (await upload()).last = i + 1;
  const run = gc.collect('emergency');
  await started.promise;
  try {
    await new Promise(done => setImmediate(done));
    await assert.rejects(gc.hold([seen[1]]), /removal in progress/);
  } finally {
    resume.resolve();
  }
  assert.equal(await run, 3);
  assert.equal(await gc.collect('emergency'), 0);
  assert.equal(seen.length, 4);
  assert.equal(gc.stats().deleteFailures, 1);
  assert.equal(gc.stats().collectionReasons.emergency, 1);
});

test('an idle eviction counts one successful reupload per hash within five minutes', async t => {
  const { gc, upload, tick } = pool(t, managed);
  await gc.resolve('redacted-source', upload);
  tick(60000);
  assert.equal(await gc.collect(), 1);
  assert.equal(gc.stats().collectionReasons.idle, 1);
  await Promise.all(Array.from({ length: 12 }, () => gc.resolve('redacted-source', upload)));
  assert.equal(gc.stats().reuploads5m, 1);
  tick(60000);
  assert.equal(await gc.collect(), 1);
  tick(300001);
  await gc.resolve('redacted-source', upload);
  assert.equal(gc.stats().reuploads5m, 1);
  assert(!JSON.stringify(gc.stats()).includes('redacted-source'));
});

test('inventory failures are classified without retaining payloads and recover on a valid snapshot', async t => {
  let step = 0;
  const reasons = [];
  const { gc, upload, tick, remote } = pool(t, {
    ...managed,
    onError: (_e, stage, reason) => {
      if (stage === 'inventory') reasons.push(reason);
    },
    inventory: async () => {
      const rows = [...remote.values()];
      switch (step++) {
        case 0:
          return [...rows, rows[0]];
        case 1:
          return [...rows, { ...rows[0], id: 'other' }];
        case 2:
          return [{ ...rows[0], account: 'other' }];
        case 3:
          throw Object.assign(Error('private-url'), { code: 'ETIMEDOUT' });
        case 4:
          throw Object.assign(Error('private-url'), { code: 'private-key' });
        default:
          return rows;
      }
    }
  });
  for (let i = 0; i < 100; i++) (await upload()).last = 1;
  for (let i = 0; i < 5; i++) {
    assert.equal(await gc.collect('emergency'), 0);
    tick(61000);
  }
  assert.deepEqual(reasons, ['DUPLICATE_ID', 'DUPLICATE_REFERENCE', 'OWNER_MISMATCH', 'ETIMEDOUT', 'INVENTORY_REQUEST_FAILED']);
  assert.equal(gc.stats().listFailures, 5);
  assert(!JSON.stringify(gc.stats()).includes('private'));
  assert.equal(await gc.collect('emergency'), 10);
  assert.equal(gc.stats().inventoryFailures.ETIMEDOUT, 1);
});

test('a lease acquired during the probe protects the next candidate in the same batch', async t => {
  const started = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const removed = [];
  const { gc, remote, upload } = pool(t, {
    ...managed,
    remove: async r => {
      removed.push(r.id);
      if (removed.length === 1) {
        started.resolve();
        await resume.promise;
      }
      remote.delete(r.id);
    }
  });
  for (let i = 0; i < 100; i++) (await upload()).last = i + 1;
  const batch = gc.collect('emergency');
  await started.promise;
  const lease = gc.hold(['ref-file-2']);
  resume.resolve();
  const [count, release] = await Promise.all([batch, lease]);
  assert.equal(count, 10);
  assert(!removed.includes('file-2'));
  assert.equal(new Set(removed).size, 10);
  await release();
});

test('a deleted reference stays unusable after tombstone expiry in three fresh processes', { timeout: 20000 }, async t => {
  const { gc, upload, tick, directory, remote } = pool(t, managed);
  const item = await gc.resolve('reusable', upload);
  tick(60001);
  assert.equal(await gc.collect('major'), 1);
  assert.equal(remote.size, 0);
  await gc.collect('emergency');
  tick(601000);
  const code = `
 import { MediaGC, shutdownLogger } from 'alemonjs';
 import assert from 'node:assert/strict';
 const gc=new MediaGC({directory:process.argv[1],namespace:['demo','bot','files'],now:()=>1661001,
 capability:{upload:true,list:true,delete:true,maxItems:100},owns:()=>true,validUntil:()=>9999999,
 reconcile:{takeoverHistory:true,lastUsedAt:r=>r.last},inventory:async()=>[],remove:async()=>assert.fail(),isQuota:()=>false});
 try {
 await assert.rejects(gc.touch(process.argv[2],false,process.argv[3]),{code:'MEDIA_EXPIRED'});
 await assert.rejects(gc.verifyReferences([process.argv[2]]),{code:'MEDIA_EXPIRED'});
 }finally{gc.close();await shutdownLogger();}
 `;
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', code, directory, item.reference, item.id], {
        cwd: new URL('..', import.meta.url),
        stdio: ['ignore', 'ignore', 'inherit']
      });
      assert.equal((await once(child, 'exit'))[0], 0);
    })
  );
  assert.notEqual((await gc.resolve('reusable', upload)).reference, item.reference);
});

test('successful send protection is durable, scales at 90 and failed sends do not extend it', async t => {
  const { gc, make, upload, remote, tick } = pool(t, managed);
  const a = await gc.resolve('sent', upload);
  const b = await gc.resolve('failed', upload);
  await (
    await gc.hold([a.reference])
  )(true);
  await (
    await gc.hold([b.reference])
  )(false);
  for (let i = 2; i < 90; i++) (await upload()).last = 1000000;
  tick(29999);
  const other = make({ reconcile: { ...managed.reconcile, takeoverHistory: false } });
  assert.equal(await other.collect('emergency'), 1);
  assert(remote.has(a.id) && !remote.has(b.id));
  assert.equal(other.stats().postSendProtected, 1);
  (await upload()).last = 1000000;
  tick(2);
  assert.equal(await other.collect('emergency'), 1);
  assert(!remote.has(a.id));
});

test('aged simultaneous cache hits share one full verification and reject an unavailable inventory', async t => {
  let offline = false,
    reads = 0;
  const { gc, remote, tick, upload } = pool(t, {
    ...managed,
    inventory: async () => {
      reads++;
      if (offline) throw Object.assign(Error('offline'), { code: 'ETIMEDOUT' });
      return [...remote.values()];
    }
  });
  const a = await gc.resolve('same', upload);
  tick(60001);
  const before = reads;
  const values = await Promise.all(Array.from({ length: 24 }, () => gc.resolve('same', upload)));
  assert(values.every(v => v.id === a.id));
  assert.equal(reads - before, 1);
  tick(60001);
  offline = true;
  await assert.rejects(gc.resolve('same', upload), { code: 'MEDIA_VERIFICATION_FAILED' });
  assert.equal(gc.stats().resourceVerifyFailed, 1);
  tick(61000);
  offline = false;
  remote.clear();
  const b = await gc.resolve('same', upload);
  assert.notEqual(a.id, b.id);
  assert.equal(gc.stats().missingItems, 1);
});

test('default low inventory retains idle and hot temporary uploads for 24 and 72 hours', async t => {
  const hour = 3600000;
  const { gc, tick, remote, upload } = pool(t, { ...managed, graceMs: undefined, idleMs: undefined, validUntil: () => 90 * 24 * hour });
  const cold = await gc.resolve('low', upload, true);
  const hot = await gc.resolve('hot', upload);
  await gc.resolve('hot', upload);
  await gc.resolve('hot', upload);
  tick(24 * hour - 1);
  assert.equal(await gc.collect(), 0);
  tick(1);
  assert.equal(await gc.collect(), 1);
  assert(!remote.has(cold.id) && remote.has(hot.id));
  tick(48 * hour);
  assert.equal(await gc.collect(), 1);
  assert.equal(remote.size, 0);
});

test('post-send protection persists through reload at each pressure tier', async t => {
  for (const [used, duration] of [
    [60, 600000],
    [70, 180000],
    [80, 60000],
    [90, 30000]
  ]) {
    const { gc, make, tick, upload } = pool(t, { ...managed, reconcile: { ...managed.reconcile, takeoverHistory: false } });
    for (let n = 1; n < used; n++) (await upload()).last = 1;
    const item = await gc.resolve('sent', upload);
    await (
      await gc.hold([item.reference])
    )(true);
    const other = make();
    tick(duration - 1);
    assert.equal(await other.collect(), 0);
    assert.equal(other.stats().postSendProtected, 1);
    tick(1);
    assert.equal(await other.collect(), 1);
    assert.equal(other.stats().postSendProtected, 0);
  }
});

test('listed references expire inside a fresh snapshot and recover after confirmed renewal', async t => {
  const { gc, upload, make, tick } = pool(t, { ...managed, validUntil: r => r.until });
  const item = await upload();
  item.until = 1000500;
  await gc.verifyReferences([item.reference]);
  tick(500);
  await assert.rejects(make().touch(item.reference, false, item.id), { code: 'MEDIA_EXPIRED' });
  await assert.rejects(gc.verifyReferences([item.reference]), { code: 'MEDIA_EXPIRED' });
  item.until += 60000;
  await gc.verifyReferences([item.reference]);
  await make({ inventory: async () => assert.fail('fresh deadline should be shared') }).touch(item.reference, false, item.id);
});

for (const method of ['persist', 'load'])
  test('sent protection survives transient lease ' + method + ' failure and retry', async t => {
    const { MediaIndex } = await import('../lib/platform/media-index.js');
    const { gc, make, upload, tick, deleted } = pool(t, managed);
    const item = await gc.resolve('retry', upload);
    const release = await gc.hold([item.reference]);
    const original = MediaIndex.prototype[method];
    let failed = false;
    try {
      MediaIndex.prototype[method] = async function (...args) {
        if (!failed) {
          failed = true;
          throw new Error('transient lease failure');
        }
        return original.apply(this, args);
      };
      await release(true);
    } finally {
      MediaIndex.prototype[method] = original;
    }
    assert(failed);
    await new Promise(resolve => setTimeout(resolve, 1300));
    tick(61000);
    const peer = make();
    await peer.collect('major');
    assert.equal(peer.stats().postSendProtected, 1);
    assert.deepEqual(deleted, []);
    tick(540000);
    await peer.collect('major');
    assert.deepEqual(deleted, [item.id]);
  });

test('three processes reject expired inventory and respect another sender’s protected delete boundary', { timeout: 20000 }, async t => {
  const { gc, upload, tick, directory, remote, deleted } = pool(t, { ...managed, validUntil: r => r.until });
  const expired = await upload();
  expired.until = 1000010;
  const good = await upload();
  good.until = 9999999;
  await gc.verifyReferences([expired.reference, good.reference]);
  await (
    await gc.hold([good.reference])
  )(true);
  tick(10);
  const code = `
    import { MediaGC, shutdownLogger } from 'alemonjs';
    import assert from 'node:assert/strict';
    const items=JSON.parse(process.argv[2]);
    const gc=new MediaGC({directory:process.argv[1],namespace:['demo','bot','files'],now:()=>1000010,
      capability:{upload:true,list:true,delete:true,maxItems:100},owns:()=>true,validUntil:r=>r.until,
      reconcile:{takeoverHistory:true,lastUsedAt:r=>r.last},inventory:async()=>items,remove:async()=>assert.fail(),isQuota:()=>false});
    try{
      await assert.rejects(gc.verifyReferences([items[0].reference]),{code:'MEDIA_EXPIRED'});
      await gc.verifyReferences([items[1].reference]);
      await assert.rejects(gc.delete(items[1]),{code:'MEDIA_BUSY'});
    }finally{gc.close();await shutdownLogger();}
  `;
  await Promise.all(
    Array.from({ length: 3 }, async () => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', code, directory, JSON.stringify([...remote.values()])], {
        cwd: new URL('..', import.meta.url),
        stdio: ['ignore', 'ignore', 'inherit']
      });
      assert.equal((await once(child, 'exit'))[0], 0);
    })
  );
  tick(599989);
  await assert.rejects(gc.delete(good), { code: 'MEDIA_BUSY' });
  assert.deepEqual(deleted, []);
  tick(1);
  await gc.delete(good);
  assert.deepEqual(deleted, [good.id]);
});

test('large collections retain stable priority beyond skipped candidates and recheck inventory after each wave', async t => {
  const { createHash } = await import('node:crypto');
  const namespace = ['demo', 'bot', 'files'];
  const entries = Array.from({ length: 640 }, (_, i) => ({
    resource: { account: 'bot', id: String(i), reference: 'ref-' + i },
    key: i.toString(16).padStart(64, '0'),
    last: 2000 + (i * 47) % 11, hits: i % 4, until: 2000000, retryAfter: 0
  }));
  const ordered = [...entries].sort((a, b) => Number(a.hits >= 3) - Number(b.hits >= 3) || a.last - b.last);
  const inventory = ordered.slice(50).map(e => e.resource);
  // Same ID with a different handle is not authority to remove the old handle.
  inventory.unshift({ ...ordered[49].resource, reference: 'replacement' });
  inventory.push({ ...ordered[50].resource, reference: 'duplicate' });
  const removed = [];
  const { gc, directory } = pool(t, {
    maxItems: 1000, batchSize: 8,
    inventory: async () => inventory,
    remove: async item => {
      removed.push(item.id);
      if (removed.length === 1) inventory.splice(2, 1);
    }
  });
  const file = createHash('sha256').update(JSON.stringify(namespace)).digest('hex') + '.json';
  writeFileSync(join(directory, file), JSON.stringify({ version: 1, namespace, entries }));
  assert.equal(await gc.collect('minor'), 8);
  assert.deepEqual(removed, [ordered[50], ...ordered.slice(52, 59)].map(e => e.resource.id));
});

test('candidate selection matches stable sorting for short batches, ties, and exhaustive fallback', async () => {
  const { candidateOrder } = await import('../lib/platform/media-candidates.js');
  const compare = (a, b) => a.score - b.score;
  for (const length of [0, 1, 31, 32, 33, 255, 256, 257, 10000]) {
    for (const score of [i => i, i => -i, i => i % 7, () => 0]) {
      const values = Array.from({ length }, (_, i) => ({ score: score(i), i }));
      const expected = values.slice().sort(compare);
      const at = candidateOrder(values, compare);
      for (let i = 0; i < length; i++) assert.equal(at(i), expected[i]);
    }
  }
});

test('closing a replaced pool settles its probe without launching more deletes', async t => {
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const removed = [];
  const { gc, remote, upload, make } = pool(t, {
    ...managed,
    remove: async item => {
      removed.push(item.id);
      started.resolve();
      await resume.promise;
      remote.delete(item.id);
    }
  });
  for (let i = 0; i < 100; i++) (await upload()).last = i + 1;
  const batch = gc.collect('emergency');
  await started.promise;
  gc.close();
  const next = make();
  resume.resolve();
  assert.equal(await batch, 1);
  assert.deepEqual(removed, ['file-1']);
  const release = await next.hold(['ref-file-2']);
  await release();
});

test('a changed protection list is rechecked after the first asynchronous delete', async t => {
  const protectedIds = [];
  const removed = [];
  const { gc, remote, upload } = pool(t, {
    ...managed,
    reconcile: { ...managed.reconcile, protectedIds },
    remove: async item => {
      removed.push(item.id);
      if (removed.length === 1) protectedIds.push('file-2');
      remote.delete(item.id);
    }
  });
  for (let i = 0; i < 100; i++) (await upload()).last = i + 1;
  assert.equal(await gc.collect('emergency'), 10);
  assert.ok(!removed.includes('file-2'));
  assert.ok(remote.has('file-2'));
});

test('throwing media diagnostics cannot discard successful siblings of a failed delete', async t => {
  const removed = [];
  const { gc, remote, upload } = pool(t, {
    ...managed,
    reconcile: { ...managed.reconcile, rateLimited: e => e.message === 'limited' },
    remove: async item => {
      if (item.id === 'file-2') throw Error('limited');
      removed.push(item.id);
      remote.delete(item.id);
    },
    onError() { throw Error('diagnostic failure'); },
    async onCollection() { throw Error('summary failure'); }
  });
  for (let i = 0; i < 100; i++) (await upload()).last = i + 1;
  assert.equal(await gc.collect('emergency'), 3);
  assert.deepEqual(removed, ['file-1', 'file-3', 'file-4']);
  assert.equal(gc.stats().deleteFailures, 1);
  assert.equal(await gc.collect('emergency'), 0);
  assert.equal(removed.length, 3);
});

test('a failed probe uses the refreshed inventory and skips newly missing handles', async t => {
  const attempts = [];
  const { gc, upload, remote } = pool(t, {
    ...managed,
    remove: async item => {
      attempts.push(item.id);
      if (attempts.length === 1) {
        remote.delete('file-2');
        (await upload()).last = 102;
        throw Error('probe failed');
      }
      remote.delete(item.id);
    }
  });
  for (let i = 0; i < 100; i++) (await upload()).last = i + 1;
  await gc.collect('emergency');
  assert.equal(attempts[0], 'file-1');
  assert.ok(attempts.length > 1);
  assert.ok(!attempts.includes('file-2'));
  assert.ok(gc.stats().missingItems >= 1);
});

import test, { after } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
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
    import { createServer } from 'node:http';
import { once } from 'node:events';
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

test('inventory recovery prioritizes known temporary resources and respects short emergency grace', async t => {
  const { gc, tick, remote, deleted, upload, make } = pool(t, {
    maxItems: 3,
    reconcile: { takeoverHistory: true, lastUsedAt: r => r.last, emergencyGraceMs: 20 }
  });
  const historical = await upload();
  historical.last = 100;
  const manual = await gc.resolve('manual', upload, true);
  const temporary = await gc.resolve('temporary', upload);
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
  await gc.resolve('manual', put, true);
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
  for (let i = 0; i < 64; i++) (await upload()).last = 100;
  let calls = 0;
  await gc.resolve('new', async () => {
    calls++;
    if (remote.size >= 64) throw Error('full');
    return upload();
  });
  assert.equal(calls, 2);
  assert.equal(deleted.length, 10);
  assert.equal(gc.policy.maxItems, 64);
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

test('an unreachable list permits only a known temporary victim, never history or a manual entry', async t => {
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
  await gc.resolve('manual', upload, true);
  const temp = await gc.resolve('temp', upload);
  tick(5000);
  offline = true;
  await gc.resolve('new', async () => {
    if (remote.size === 3) throw Error('full');
    return upload();
  });
  assert.deepEqual(deleted, [temp.id]);
});

test('simultaneous quota errors share one rescue and do not learn a capacity from failed retries', async t => {
  const metrics = [];
  const { gc, deleted, upload } = pool(t, { ...managed, onCollection: s => metrics.push(s) });
  for (let i = 0; i < 64; i++) (await upload()).last = 1;
  let calls = 0;
  const fail = async () => {
    calls++;
    throw Error('full');
  };
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => gc.resolve('request' + i, fail)));
  assert.equal(results.filter(r => r.status === 'rejected').length, 8);
  assert.equal(calls, 16);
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

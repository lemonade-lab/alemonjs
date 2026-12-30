// Local inventory simulator. No credentials, network, or S3.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const { MediaGC } = await import(process.argv[2] ? pathToFileURL(resolve(process.argv[2])).href : '../lib/platform/media-gc.js');
const root = await mkdtemp(join(tmpdir(), 'inventory-regression-'));
const totals = { rounds: 30, overflows: 0, cacheMisses: 0, repeatedDeletes: 0, unsafe: 0, refused: 0, peak: 0 };
async function scenario(day, name, n, run) {
  let now = 1700000000000 + day * 86400000,
    next = 0;
  const item = () => ({ id: String(++next), reference: 'ref-' + next, created: now - 3600000 });
  const remote = Array.from({ length: n }, item);
  const deleted = new Set(),
    held = new Set();
  const pools = [];
  const start = () => {
    const gc = new MediaGC({
      directory: root,
      namespace: ['sim', String(day), name],
      now: () => now,
      capacityWaitMs: 0,
      capability: { upload: true, list: true, delete: true, maxItems: 100 },
      owns: r => r.reference === 'ref-' + r.id,
      validUntil: r => r.created + 86400000 + Number(r.id),
      reconcile: { takeoverHistory: name === 'delete', lastUsedAt: r => r.created },
      isQuota: () => false,
      inventory: async () => remote.slice(),
      remove: async r => {
        if (held.has(r.id)) totals.unsafe++;
        if (deleted.has(r.id)) totals.repeatedDeletes++;
        deleted.add(r.id); // delayed list, even though DELETE succeeded
      }
    });
    pools.push(gc);
    return gc;
  };
  const upload = async () => item();
  try {
    await run({ start, upload, remote, tick: ms => (now += ms), held, deleted });
    if (name !== 'delete') {
      totals.peak = Math.max(totals.peak, next);
      if (next > 90) totals.overflows++;
    }
  } finally {
    pools.forEach(gc => gc.close());
  }
}
// Keep one ledger across 30 days, including adapter restarts and concurrent
// arrivals while a stale page omits one live image. No external writer.
async function mixed() {
  let now = 1700000000000,
    next = 0,
    peak = 0,
    refused = 0,
    unsafe = 0,
    hidden,
    accepted = 0,
    deleted = 0,
    externalCleanup = 0;
  const remote = new Map(),
    held = new Set();
  const item = () => ({ id: String(++next), reference: 'ref-' + next, created: now });
  const create = async () => {
    const r = item();
    remote.set(r.id, r);
    peak = Math.max(peak, remote.size);
    return r;
  };
  for (let i = 0; i < 85; i++) await create();
  const make = () =>
    new MediaGC({
      directory: root,
      namespace: ['sim', 'mixed'],
      now: () => now,
      capacityWaitMs: 500,
      capability: { upload: true, list: true, delete: true, maxItems: 100 },
      owns: r => r.reference === 'ref-' + r.id,
      validUntil: r => r.created + 90 * 86400000,
      reconcile: { takeoverHistory: false, lastUsedAt: r => r.created, emergencyGraceMs: 5000 },
      isQuota: () => false,
      inventory: async () => [...remote.values()].filter(r => r.id !== hidden),
      remove: async r => {
        if (held.has(r.id) || !remote.delete(r.id)) unsafe++;
        deleted++;
      }
    });
  let gc = make();
  try {
    for (let day = 0; day < 30; day++) {
      if (day && day % 5 === 0) {
        gc.close();
        gc = make();
      }
      const event = 'event-' + day;
      const send = async key => {
        const r = await gc.resolve(key, create, true, undefined, event);
        await gc.retainScope(event, r.reference);
        held.add(r.id);
        accepted++;
      };
      for (let i = 0; i < 5; i++) await send(event + '-' + i);
      await gc.collect('emergency');
      hidden = [...held][day % 5];
      now += [1000, 31000, 60000, 120000, 600000][day % 5];
      const result = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => send(event + '-overflow-' + i)));
      for (const r of result) {
        if (r.status === 'fulfilled') continue;
        assert.equal(r.reason.code, 'MEDIA_QUOTA_EXCEEDED');
        refused++;
      }
      hidden = undefined;
      await gc.releaseScope(event);
      held.clear();
      now += 60001;
      await gc.collect('major');
      // Record stragglers before restoring identical starting inventory on
      // each day. This cleanup is outside GC and never touches a held image.
      for (const id of remote.keys())
        if (Number(id) > 85) {
          remote.delete(id);
          externalCleanup++;
        }
      assert.equal(remote.size, 85);
      now += 86400000;
    }
    const result = { mixedDays: 30, accepted, refused, peak, deleted, externalCleanup, unsafe };
    console.log(JSON.stringify(result));
    if (!process.argv[2]) assert.deepEqual(result, { mixedDays: 30, accepted: 150, refused: 600, peak: 90, deleted: 150, externalCleanup: 0, unsafe: 0 });
  } finally {
    gc.close();
  }
}

try {
  for (let day = 0; day < 30; day++) {
    const lag = [31000, 60000, 120000, 301000, 600000][day % 5];
    for (const name of ['delayed', 'rollback']) {
      await scenario(day, name, 89, async ({ start, upload, remote, tick, held }) => {
        const gc = start();
        const a = await gc.resolve('a', upload, true);
        await gc.retainScope('event', a.reference);
        held.add(a.id);
        if (name === 'rollback') {
          remote.push(a);
          await gc.collect('emergency');
          remote.pop();
        }
        tick(name === 'rollback' ? 1000 : lag);
        try {
          await start().resolve('b', upload, false, undefined, 'event');
        } catch (error) {
          if (error.code !== 'MEDIA_QUOTA_EXCEEDED') throw error;
          totals.refused++;
        }
        await gc.releaseScope('event');
      });
    }
    await scenario(day, 'cache', 49, async ({ start, upload, remote, tick, held }) => {
      const gc = start();
      const a = await gc.resolve('same', upload, true);
      await gc.retainScope('one', a.reference);
      held.add(a.id);
      tick(lag);
      const other = start();
      await other.collect('emergency');
      remote.push(a);
      if ((await other.resolve('same', upload)).id !== a.id) totals.cacheMisses++;
      await gc.releaseScope('one');
    });
    await scenario(day, 'delete', 100, async ({ start, tick, deleted }) => {
      assert.equal(await start().collect('emergency'), 10);
      tick(lag);
      await start().collect('emergency');
      assert(deleted.size >= 10);
    });
  }
  console.log(JSON.stringify(totals));
  await mixed();
  if (!process.argv[2]) assert.deepEqual(totals, { rounds: 30, overflows: 0, cacheMisses: 0, repeatedDeletes: 0, unsafe: 0, refused: 60, peak: 90 });
} finally {
  await rm(root, { recursive: true, force: true });
}

// Seeded, accelerated platform inventory. No S3, credentials, or real platform requests.
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import timers from 'node:timers/promises';
import { syncBuiltinESMExports } from 'node:module';
const baseline = process.argv[2];
let sleeps = 0;
// Isolated script only. Collapse simulated quota backoff to an event-loop turn.
// Real timers, cross-process locks and deadlines are covered by the contract suite.
if (process.env.MEDIA_SIM_FAST === '1') {
  timers.setTimeout = async () => {
    sleeps++;
    await timers.setImmediate();
  };
  syncBuiltinESMExports();
}
const { MediaGC } = await import(baseline ? pathToFileURL(resolve(baseline)).href : '../lib/platform/media-gc.js');
const directory = await mkdtemp(join(tmpdir(), 'media-long-'));
const day = 86400000;
const start = 1700000000000;
let now = start,
  seed = 20261230;
let created = 0,
  removed = 0,
  failed = 0,
  manual = 0,
  quota = 0,
  inventories = 0,
  peak = 0,
  unsafe = 0;
const remote = new Map(),
  held = new Set(),
  times = [];
const durations = [];
const make = () =>
  new MediaGC({
    directory,
    namespace: ['stress', '100', 'image'],
    now: () => now,
    capability: { upload: true, delete: true, list: true, maxItems: 100 },
    reconcile: { takeoverHistory: true, lastUsedAt: r => r.created, emergencyGraceMs: 5000 },
    owns: r => r.owner === 'stress',
    validUntil: r => r.created + 90 * day,
    isQuota: e => e.message === 'full',
    inventory: async () => {
      inventories++;
      return [...remote.values()];
    },
    remove: async r => {
      if (held.has(r.id) || !remote.delete(r.id)) {
        unsafe++;
        throw Error('unsafe removal');
      }
      removed++;
    }
  });
let gc = make();
const upload = async () => {
  if (remote.size >= 100) {
    quota++;
    throw Error('full');
  }
  const id = String(++created);
  const r = { id, reference: 'ref-' + id, created: now, owner: 'stress' };
  remote.set(id, r);
  peak = Math.max(peak, remote.size);
  return r;
};
try {
  // 500 simultaneous readers of the same source per burst.
  for (let i = 0; i < 2; i++) {
    const results = await Promise.all(Array.from({ length: 500 }, () => gc.resolve('help', upload)));
    assert.equal(new Set(results.map(r => r.id)).size, 1);
  }
  assert.equal(created, 1);
  for (let wave = 0; wave < 250; wave++) {
    now = start + Math.floor(((wave + 1) * 30 * day) / 250);
    if (wave && wave % 25 === 0) {
      gc.close();
      gc = make();
    }
    const tasks = Array.from({ length: 40 }, async (_, n) => {
      const key = 'panel-' + (wave * 40 + n);
      const isManual = (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) % 10 === 0;
      if (isManual) manual++;
      const before = performance.now();
      try {
        const r = await gc.resolve(key, upload, isManual, undefined, key);
        held.add(r.id);
        if (!baseline) await gc.retainScope(key, r.reference);
        return { key, r };
      } catch (error) {
        if (error.message !== 'full') throw error;
        failed++;
      } finally {
        times.push(performance.now() - before);
      }
    });
    const completed = (await Promise.all(tasks)).filter(Boolean);
    assert.equal(unsafe, 0);
    await Promise.all(
      completed.map(async ({ key, r }) => {
        assert(remote.has(r.id));
        held.delete(r.id);
        if (!baseline) await gc.releaseScope(key);
      })
    );
    if (!baseline) {
      const leases = (await readdir(directory)).find(name => name.endsWith('.leases'));
      const ledger = JSON.parse(await readFile(join(directory, leases), 'utf8'));
      assert.deepEqual(ledger.leases, {});
      assert.deepEqual(ledger.capacity.tickets, []);
      assert(peak <= 90);
    }
    if ([7, 57, 249].includes(wave)) durations.push({ day: Math.round((now - start) / day), requests: times.length, failed, used: remote.size });
  }
  times.sort((a, b) => a - b);
  const pct = p => +times[Math.floor(times.length * p)].toFixed(2);
  console.log(
    JSON.stringify({
      baseline: !!baseline,
      seed: 20261230,
      acceleratedSleeps: sleeps,
      unique: times.length,
      manual,
      helpRequests: 1000,
      created,
      removed,
      peak,
      failed,
      quota,
      inventories,
      unsafe,
      ms: [pct(0.5), pct(0.95), pct(0.99)],
      rssMiB: Math.round(process.memoryUsage().rss / 1048576),
      durations
    })
  );
  assert.equal(unsafe, 0);
  assert(peak <= 100);
  if (!baseline) {
    assert.equal(failed, 0);
    assert(peak <= 90);
    assert.equal(quota, 0);
    // Repeatedly fill every usable slot with a single live event, then
    // attempt a fresh burst. Restart the adapter between simulated days.
    let refused = 0;
    const before = created;
    for (let round = 0; round < 30; round++) {
      now += day;
      gc.close();
      gc = make();
      const event = 'round-' + round;
      const group = await Promise.all(
        Array.from({ length: 90 }, async (_, i) => {
          const r = await gc.resolve(event + '-' + i, upload, i % 2 === 0, undefined, event);
          held.add(r.id);
          await gc.retainScope(event, r.reference);
          return r;
        })
      );
      assert.equal(remote.size, 90);
      const overflow = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => gc.resolve(event + '-extra-' + i, upload, true, undefined, event)));
      assert(overflow.every(r => r.status === 'rejected' && r.reason.code === 'MEDIA_QUOTA_EXCEEDED'));
      refused += overflow.length;
      assert.equal((await gc.resolve(event + '-0', upload)).id, group[0].id);
      assert.equal(held.size, 90);
      await gc.releaseScope(event);
      held.clear();
      const file = (await readdir(directory)).find(name => name.endsWith('.leases'));
      const ledger = JSON.parse(await readFile(join(directory, file), 'utf8'));
      assert.deepEqual(ledger.capacity.tickets, []);
      assert.deepEqual(ledger.leases, {});
    }
    assert.equal(created - before, 2700);
    assert.equal(peak, 90);
    assert.equal(quota, 0);
    assert.equal(unsafe, 0);
    console.log(JSON.stringify({ saturatedDays: 30, accepted: created - before, refused, peak, quota, unsafe }));
  }
} finally {
  gc.close();
  await rm(directory, { recursive: true, force: true });
}

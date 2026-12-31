// Real account lock and index, simulated platform clock. No S3 or network.
import { mkdtemp, rm } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
const baseline = process.argv[2];
const { MediaGC } = await import(baseline ? pathToFileURL(resolve(baseline)).href : '../lib/platform/media-gc.js');
// Evenly spaced unique images. Measure immediate admission, with no waiting backlog.
for (const rate of [1, 2, 3, 5, 10]) {
  const directory = await mkdtemp(join(tmpdir(), 'throughput-'));
  const live = new Map(),
    sent = new Map();
  let removed = 0,
    now = 1700000000000,
    accepted = 0,
    refused = 0,
    reads = 0,
    peak = 0;
  const seconds = 180;
  const gc = new MediaGC({
    directory,
    namespace: ['sim', 'throughput'],
    now: () => now,
    capacityWaitMs: 0,
    capability: { upload: true, list: true, delete: true, maxItems: 100 },
    owns: r => r.reference === 'ref-' + r.id,
    validUntil: r => r.created + 90 * 86400000,
    reconcile: { takeoverHistory: true, lastUsedAt: r => r.created, emergencyGraceMs: 5000 },
    isQuota: () => false,
    inventory: async () => {
      reads++;
      return [...live.values()];
    },
    remove: async r => {
      assert(now - sent.get(r.id) >= 30000);
      assert(live.delete(r.id));
      removed++;
    }
  });
  try {
    for (let i = 0; i < seconds * rate; i++) {
      now = 1700000000000 + Math.floor((i * 1000) / rate);
      const id = String(i);
      try {
        const r = await gc.resolve(id, async () => {
          const item = { id, reference: 'ref-' + id, created: now };
          live.set(id, item);
          peak = Math.max(peak, live.size);
          return item;
        });
        const release = await gc.hold([r.reference]);
        assert(live.has(r.id));
        sent.set(r.id, now);
        await release(true);
        accepted++;
      } catch (error) {
        if (error.code !== 'MEDIA_QUOTA_EXCEEDED') throw error;
        refused++;
      }
    }
    assert(peak <= 90);
    assert.equal(accepted, seconds * Math.min(rate, 3));
    assert.equal(accepted + refused, seconds * rate);
    assert.equal(sent.size, accepted);
    assert.equal(live.size, accepted - removed);
    console.log(JSON.stringify({ rate, seconds, accepted, refused, peak, reads, perSecond: +(accepted / seconds).toFixed(2) }));
  } finally {
    gc.close();
    await rm(directory, { recursive: true, force: true });
  }
}

// The provider keeps listing the same expired ID, then renews it each day.
{
  const directory = await mkdtemp(join(tmpdir(), 'listed90-'));
  const item = { id: 'listed', reference: 'ref-listed', until: 0 };
  let now = 1700000000000,
    stale = 0,
    recovered = 0,
    reads = 0;
  const make = () =>
    new MediaGC({
      directory,
      namespace: ['sim', 'listed90'],
      now: () => now,
      capability: { upload: true, list: true, delete: true, maxItems: 100 },
      owns: r => r.reference === 'ref-' + r.id,
      validUntil: r => r.until,
      reconcile: { takeoverHistory: false, lastUsedAt: () => 0 },
      inventory: async () => {
        reads++;
        return [{ ...item }];
      },
      isQuota: () => false,
      remove: async () => assert.fail('unexpected removal')
    });
  let gc = make();
  try {
    for (let day = 0; day < 90; day++) {
      item.until = now + 1000;
      await gc.verifyReferences([item.reference]);
      now += 1000;
      if (day % 10 === 0) {
        gc.close();
        gc = make();
      }
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, i) => (i % 2 ? gc.touch(item.reference, false, item.id) : gc.verifyReferences([item.reference])))
      );
      for (const result of results) {
        if (result.status === 'fulfilled') stale++;
        else assert.equal(result.reason.code, 'MEDIA_EXPIRED');
      }
      item.until = now + 60000;
      await gc.verifyReferences([item.reference]);
      recovered++;
      now += 86399000;
    }
    console.log(JSON.stringify({ listedDays: 90, attempts: 1800, stale, recovered, reads }));
    if (!baseline) {
      assert.equal(stale, 0);
      assert.equal(reads, 270);
    }
  } finally {
    gc.close();
    await rm(directory, { recursive: true, force: true });
  }
}

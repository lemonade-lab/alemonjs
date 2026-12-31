// No network or S3. The production log measured 4854 ms for a whole round,
// not the split between inventory and DELETE. Exercise several possible splits.
import process from 'node:process';
import console from 'node:console';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
const baseline = process.argv[2];
const { MediaGC } = await import(baseline ? pathToFileURL(resolve(baseline)).href : '../lib/platform/media-gc.js');
const directory = await mkdtemp(join(tmpdir(), 'gc-latency-'));
const realNow = Date.now;
async function scenario(listMs, deleteMs, real = false) {
  const remote = new Map();
  let warm = false;
  let now = realNow(),
    id = 0,
    active = 0,
    peak = 0,
    unsafe = 0,
    lists = 0,
    rounds = 0,
    elapsed = 0;
  const clock = () => (real ? realNow() : now);
  if (!real) Date.now = clock;
  const add = () => {
    const r = { id: String(++id), reference: 'ref-' + id, created: clock() - 3600000 };
    remote.set(r.id, r);
  };
  const gc = new MediaGC({
    directory,
    namespace: ['latency', String(listMs), String(real)],
    now: clock,
    capability: { upload: true, list: true, delete: true, maxItems: 100 },
    owns: r => r.reference === 'ref-' + r.id,
    validUntil: r => r.created + 90 * 86400000,
    reconcile: { takeoverHistory: true, lastUsedAt: r => r.created, protectedIds: ['2'] },
    isQuota: () => false,
    inventory: async () => {
      if (!warm) return [...remote.values()];
      lists++;
      if (real) await sleep(listMs);
      else now += listMs;
      return [...remote.values()];
    },
    remove: async r => {
      peak = Math.max(peak, ++active);
      if (real) await sleep(deleteMs);
      else {
        // Simultaneous requests complete at the same virtual instant.
        const end = now + deleteMs;
        await Promise.resolve();
        now = Math.max(now, end);
      }
      active--;
      if (r.id === '1' || r.id === '2' || !remote.delete(r.id)) unsafe++;
    }
  });
  try {
    while (remote.size < 100) add();
    // Warm the index outside the measured interval, as on an active bot.
    await gc.touch('ref-1');
    const release = await gc.hold(['ref-1']);
    warm = true;
    const days = real ? 1 : 30;
    for (let day = 0; day < days; day++) {
      while (remote.size < 100) add();
      const start = clock();
      do {
        if (clock() !== start) now += 1000;
        const freed = await gc.collect('minor');
        assert.ok(freed >= 1 && freed <= 10);
        rounds++;
      } while (!real && remote.size >= 90);
      elapsed += clock() - start;
      now += 86400000;
    }
    const result = { real, days, listMs, deleteMs, rounds, lists, peak, unsafe, remaining: remote.size, meanMs: Math.round(elapsed / days) };
    console.log(JSON.stringify(result));
    assert.equal(unsafe, 0);
    assert(peak <= 3);
    assert.equal(rounds, lists);
    if (deleteMs >= 1500 || listMs + deleteMs >= 6000) {
      // The probe used up the DELETE window or reached the whole-round limit.
      assert.equal(peak, 1);
      assert.equal(rounds, days * 11);
    } else if (!baseline) {
      assert(peak >= 2);
      assert(rounds <= days * 3);
    }
    await release();
  } finally {
    gc.close();
    Date.now = realNow;
  }
}
try {
  await scenario(4000, 850, true);
  for (const pair of [
    [4000, 850],
    [4600, 250],
    [3500, 1350],
    [5500, 500],
    [3200, 1500]
  ])
    await scenario(...pair);
} finally {
  await rm(directory, { recursive: true, force: true });
}

// Real account lock and index, simulated platform clock. No S3 or network.
import { mkdtemp, rm, readdir, stat } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import console from 'node:console';
const baseline = process.argv[2];
const { MediaGC } = await import(baseline ? pathToFileURL(resolve(baseline)).href : '../lib/platform/media-gc.js');
const directory = await mkdtemp(join(tmpdir(), 'reuse90-'));
const live = new Map();
let now = 1700000000000,
  uploads = 0,
  deleted = 0,
  reads = 0,
  stale = 0,
  peak = 0,
  attempts = 0,
  maxBytes = 0;
const make = () =>
  new MediaGC({
    directory,
    namespace: ['sim', 'reuse90'],
    now: () => now,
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
      assert(live.delete(r.id));
      deleted++;
    }
  });
let gc = make();
const upload = async () => {
  const id = String(++uploads);
  const item = { id, reference: 'ref-' + id, created: now };
  live.set(id, item);
  peak = Math.max(peak, live.size);
  return item;
};
const send = async () => {
  attempts++;
  const item = await gc.resolve('same-image', upload);
  if (!live.has(item.id)) stale++;
  return item;
};
try {
  for (let day = 0; day < 90; day++) {
    if (day && day % 10 === 0) {
      gc.close();
      gc = make();
    }
    const first = await send();
    const release = await gc.hold([first.reference]);
    await release(true);
    now += 660000;
    await gc.collect('minor');
    const next = await send();
    // The platform removes a still cached resource independently every day.
    live.delete(next.id);
    now += 61000;
    const group = await Promise.all(Array.from({ length: day < 80 ? 109 : 110 }, send));
    assert.equal(new Set(group.map(v => v.id)).size, 1);
    now += 86400000 - 721000;
    for (const file of await readdir(directory)) maxBytes = Math.max(maxBytes, (await stat(join(directory, file))).size);
  }
  console.log(JSON.stringify({ days: 90, attempts, uploads, deleted, reads, peak, stale, maxBytes }));
  assert.equal(attempts, 10000);
  if (!baseline) {
    assert.equal(stale, 0);
    assert.equal(deleted, 0);
    assert.equal(uploads, 91);
    assert(maxBytes < 65536);
  }
} finally {
  gc.close();
  await rm(directory, { recursive: true, force: true });
}

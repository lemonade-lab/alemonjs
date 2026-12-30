// Run from the repository root: node packages/alemonjs/tests/media-gc.bench.mjs [base commit] [rounds]
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import assert from 'node:assert/strict';

const base = process.argv[2] ?? 'da6bbdb';
const rounds = Number(process.argv[3] ?? 3);
assert.match(base, /^[0-9a-f]{7,40}$/);
assert(Number.isSafeInteger(rounds) && rounds > 0);
const root = await mkdtemp(join(tmpdir(), 'media-bench-'));
const scenarios = [
  // initial history, locally registered, actual limit, calls, simultaneous requests, simulated ms per wave
  ['history', 100, 0, 100, 40, 8, 2000],
  ['mixed', 98, 2, 100, 40, 8, 2000],
  ['limit64', 64, 0, 64, 32, 4, 2000],
  ['burst', 0, 100, 100, 100, 100, 0],
  ['steady', 0, 0, 100, 480, 8, 3000],
  ['duplicates', 0, 0, 100, 100, 100, 0]
];
async function load(old) {
  const entry = 'platform/media-gc.ts';
  const src = 'packages/alemonjs/src';
  if (old) {
    await mkdir(join(root, 'platform'));
    for (const file of [entry, 'platform/media-policy.ts', 'file-storage.ts']) {
      await writeFile(join(root, file), execFileSync('git', ['show', base + ':' + src + '/' + file]));
    }
  }
  const outfile = join(root, old ? 'old.mjs' : 'new.mjs');
  await build({ entryPoints: [join(old ? root : src, entry)], bundle: true, format: 'esm', platform: 'node', outfile });
  return (await import(pathToFileURL(outfile))).MediaGC;
}
async function run(Impl, version, [name, history, local, limit, n, width, step], round) {
  const directory = await mkdtemp(join(root, 'pool-'));
  let seed = 20261230,
    time = 1e9,
    serial = 0;
  const rng = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const remote = new Map();
  const put = last => {
    const id = 'bot_' + ++serial;
    const resource = { id, reference: 'media:' + id, last };
    remote.set(id, resource);
    return resource;
  };
  const stats = { attempts: 0, quota: 0, lists: 0, deletes: 0, reused: 0, ok: 0, errors: 0, duplicates: 0 };
  const created = new Set();
  const gc = new Impl({
    directory,
    namespace: ['qq-bot', 'bot', 'markdown', 'image'],
    now: () => time,
    capability: { upload: true, list: true, delete: true, maxItems: 100 },
    maxItems: 100,
    reconcile: { lastUsedAt: r => r.last, takeoverHistory: version !== 'old', emergencyGraceMs: 5000 },
    inventory: async () => {
      stats.lists++;
      await delay(2);
      return [...remote.values()];
    },
    remove: async r => {
      await delay(1);
      if (!remote.delete(r.id)) stats.duplicates++;
      stats.deletes++;
    },
    isQuota: e => e.message === 'quota',
    owns: r => r.id.startsWith('bot_'),
    validUntil: () => time + 86400000
  });
  try {
    // Seed the old v1 index identically, without running either policy during setup.
    const { createHash } = await import('node:crypto');
    const hash = s => createHash('sha256').update(s).digest('hex');
    const namespace = ['qq-bot', 'bot', 'markdown', 'image'];
    const entries = Array.from({ length: local }, (_, i) => ({
      key: hash('old' + i),
      resource: put(time - 3600000),
      last: time - 3600000,
      hits: 1,
      until: time + 86400000,
      protected: false,
      retryAfter: 0
    }));
    await writeFile(join(directory, hash(JSON.stringify(namespace)) + '.json'), JSON.stringify({ namespace, version: 1, entries }));
    for (let i = 0; i < history; i++) put(time - 7200000 + i);
    const durations = [];
    const start = performance.now();
    for (let i = 0; i < n; i += width) {
      time += step;
      await Promise.all(
        Array.from({ length: Math.min(n - i, width) }, async (_, j) => {
          const id = name === 'duplicates' ? 'one' : name === 'steady' && rng() < 0.25 ? 'hot' + Math.floor(rng() * 4) : 'req' + (i + j);
          const before = performance.now();
          try {
            const r = await gc.resolve(
              id,
              async () => {
                stats.attempts++;
                await delay(3);
                if (remote.size >= limit) {
                  stats.quota++;
                  throw Error('quota');
                }
                if (created.has(id)) stats.duplicates++;
                created.add(id);
                return put(time);
              },
              false,
              () => stats.reused++
            );
            assert(remote.has(r.id));
            stats.ok++;
          } catch (error) {
            if (error.message !== 'quota') throw error;
            stats.errors++;
          }
          durations.push(performance.now() - before);
        })
      );
    }
    durations.sort((a, b) => a - b);
    const ms = performance.now() - start;
    const p = q => Number(durations[Math.ceil(durations.length * q) - 1].toFixed(2));
    return { name, version, round, n, ...stats, used: remote.size, ms: Math.round(ms), p50: p(0.5), p95: p(0.95), p99: p(0.99) };
  } finally {
    gc.close();
  }
}
try {
  const old = await load(true),
    next = await load(false);
  for (let round = 1; round <= rounds; round++)
    for (const scene of scenarios) {
      const variants = [
        ['old', old],
        ['new', next]
      ];
      if (scene[1]) variants.push(['old-opt-in', old]);
      for (const [version, Impl] of round % 2 ? variants : variants.reverse()) console.log(JSON.stringify(await run(Impl, version, scene, round)));
    }
} finally {
  await rm(root, { recursive: true, force: true });
}

// Run in a dedicated process after building. The baseline and callback workloads
// use the same async context before, during and after generation tracking.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { withAppContext } from '../lib/application/runtime/app-context.js';
import { generationStats, getAppGeneration, prepareAppGeneration, releaseAppGeneration } from '../lib/application/runtime/load-modules/app-import.js';

const n = Number(process.argv[2] ?? 50000);
assert.ok(Number.isSafeInteger(n) && n > 0);
const name = 'bench';
const ready = () => Promise.resolve(1);
const work = {
  plain: async () => {
    for (let i = 0; i < n; i++) await ready();
  },
  held: async () => {
    const gate = Promise.withResolvers();
    const waiting = withAppContext(name, () => gate.promise);
    await work.plain();
    gate.resolve(1);
    await waiting;
  },
  context: async () => {
    for (let i = 0; i < n; i++) await withAppContext(name, ready);
  },
  pending: async () => {
    for (let i = 0; i < n; i++) {
      const gate = Promise.withResolvers();
      const result = withAppContext(name, () => gate.promise);
      assert.equal(result, gate.promise);
      gate.resolve(1);
      await result;
    }
  }
};
for (const phase of ['cold', 'active', 'unloaded']) {
  if (phase === 'active') prepareAppGeneration(name, process.cwd())();
  if (phase === 'unloaded') releaseAppGeneration(name, getAppGeneration(name));
  for (const [type, run] of Object.entries(work)) {
    await run();
    const times = [];
    for (let i = 0; i < 9; i++) {
      const start = performance.now();
      await run();
      times.push(Math.round(((performance.now() - start) * 1e6) / n));
    }
    times.sort((a, b) => a - b);
    console.log(phase, type, times[4], 'ns/op');
    assert.equal(generationStats().users, 0);
  }
}

// Read concatenated, sequential ESM control and soak logs. Compare the same
// post-warmup interval across processes, even when sample spacing differs.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';

const [start, end] = process.argv.slice(2).map(Number);
assert.ok(Number.isSafeInteger(start) && Number.isSafeInteger(end) && end > start && start > 0);
let run;
const rows = [];

function finish() {
  assert.ok(run);
  const { mode, samples } = run;
  const first = samples.get(start);
  const last = samples.get(end);
  assert.ok(first && last, 'Missing interval boundary for ' + mode);
  const slope = key => Number((((last[key] - first[key]) * 1024) / (end - start)).toFixed(2));
  const row = { mode, start, end, heapStartMiB: first.heapMiB, heapEndMiB: last.heapMiB, heapKiBPerReload: slope('heapMiB') };
  if (mode !== 'control') {
    assert.equal(run.reloads, run.previous);
    row.rssKiBPerReload = slope('rssMiB');
    row.maxOldMounts = run.maxOldMounts;
    row.maxGcMs = run.maxGcMs;
  }
  rows.push(row);
  run = undefined;
}

for await (const line of createInterface({ input: process.stdin })) {
  const control = /^(\d+) ([\d.]+) MiB$/.exec(line);
  const soak = /^SOAK (setup|reload|disposed) (.*)$/.exec(line);
  if (!control && !soak) continue;
  const phase = soak?.[1];
  const data = control ? { i: Number(control[1]), heapMiB: Number(control[2]) } : JSON.parse(soak[2]);
  if (phase === 'setup' || (control && data.i === 0)) {
    if (run?.mode === 'control') finish();
    assert.ok(!run, 'Missing disposal before next process');
    run = { mode: control ? 'control' : data.observation, reloads: data.reloads, previous: -1, samples: new Map(), maxOldMounts: 0, maxGcMs: 0 };
    if (!control) continue;
  }
  assert.ok(run);
  assert.equal(run.mode === 'control', Boolean(control));
  if (!control) {
    for (const key of ['users', 'retired']) assert.equal(data[key], 0, key);
    if (phase === 'disposed') {
      assert.equal(data.generations, 0);
      assert.equal(data.directories, 0);
      finish();
      continue;
    }
    assert.equal(data.generations, 1);
    assert.ok(Number.isFinite(data.rssMiB) && Number.isFinite(data.gc.max) && Number.isInteger(data.oldMounts));
    run.maxOldMounts = Math.max(run.maxOldMounts, data.oldMounts);
    run.maxGcMs = Math.max(run.maxGcMs, data.gc.max);
  }
  assert.ok(data.i > run.previous && Number.isFinite(data.heapMiB));
  run.previous = data.i;
  if (data.i === start || data.i === end) run.samples.set(data.i, data);
}
if (run?.mode === 'control') finish();
assert.ok(!run && rows.length, 'Incomplete soak log');
for (const row of rows) console.log(JSON.stringify(row));

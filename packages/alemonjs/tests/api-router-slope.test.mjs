import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./api-router.slope.mjs', import.meta.url));
const analyze = lines => spawnSync(process.execPath, [script, '400', '800'], { input: lines.join('\n'), encoding: 'utf8' });
const point = (i, heapMiB) =>
  'SOAK reload ' +
  JSON.stringify({
    i,
    heapMiB,
    rssMiB: 100,
    generations: 1,
    retired: 0,
    users: 0,
    oldMounts: 0,
    gc: { max: 1 }
  });
const input = [
  '0 3 MiB',
  '400 10 MiB',
  '800 15 MiB',
  'SOAK setup {"observation":"compat","reloads":800}',
  point(200, 40),
  point(400, 50),
  point(600, 60),
  point(800, 58),
  'SOAK disposed {"generations":0,"directories":0,"retired":0,"users":0}'
];

test('reload growth uses identical endpoints across differently spaced series', () => {
  const result = analyze(input);
  assert.equal(result.status, 0, result.stderr);
  const rows = result.stdout
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));
  assert.deepEqual(
    rows.map(row => [row.mode, row.heapKiBPerReload]),
    [
      ['control', 12.8],
      ['compat', 20.48]
    ]
  );
});

test('incomplete or leaking soak runs cannot produce a successful report', () => {
  for (const lines of [input.slice(0, -1), input.filter(line => !line.includes('"i":400')), input.map(line => line.replace('"users":0', '"users":1'))]) {
    const result = analyze(lines);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
  }
});

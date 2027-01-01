// Cost experiment only. Directory listings cannot replace lstat on arbitrary mounts.
import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';

const root = mkdtempSync(join(tmpdir(), 'alemon-candidates-'));
const names = ['ts', 'js', 'cjs', 'mjs', 'tsx', 'jsx'].map(ext => '_middleware.' + ext);
const optional = { throwIfNoEntry: false };
const median = data => {
  const values = [...data].sort((a, b) => a - b);
  return Number(((values[3] + values[4]) / 2).toFixed(2));
};
try {
  console.log('CANDIDATES', process.platform, process.arch, process.version);
  for (const size of [1, 16, 128, 1024]) {
    const dir = join(root, 'node_modules', 'example', 'route', 'api', 'one', 'two', String(size));
    mkdirSync(dir, { recursive: true });
    for (let i = 0; i < size; i++) writeFileSync(join(dir, 'route-' + i + '.js'), '');
    const files = names.map(name => join(dir, name));
    const probe = () => {
      for (const file of files) if (lstatSync(file, optional)) return true;
      return false;
    };
    const list = () => {
      const entries = readdirSync(dir);
      return names.some(name => entries.includes(name));
    };
    const rounds = Math.max(50, Math.floor(10000 / (size + 5)));
    function run(fn) {
      let hits = 0;
      const start = performance.now();
      for (let i = 0; i < rounds; i++) if (fn()) hits++;
      const us = ((performance.now() - start) * 1000) / rounds;
      assert.equal(hits, 0);
      return us;
    }
    run(probe);
    run(list);
    const individual = [];
    const listing = [];
    for (let i = 0; i < 8; i++) {
      if (i % 2) listing.push(run(list));
      individual.push(run(probe));
      if (!(i % 2)) listing.push(run(list));
    }
    console.log('MISS_US', size, median(individual), median(listing));
    const upper = join(dir, '_MIDDLEWARE.JS');
    writeFileSync(upper, '');
    assert.equal(list(), false);
    if (size === 1) console.log('CASE_ALIAS', probe(), list());
    rmSync(upper);
    if (process.platform !== 'win32') {
      symlinkSync('absent-target', files[0]);
      assert.equal(probe(), true);
      assert.equal(list(), true);
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}

// Isolated scheduling experiment. Preload this file only in a benchmark or
// router test process. Fail on build drift instead of benchmarking a no-op.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const size = Number(process.env.ALEMON_SOAK_ADMISSIONS);
assert.ok(Number.isSafeInteger(size) && size >= 0 && size <= 1024);
assert.ok(['api-router.soak.mjs', 'api-router.test.mjs', 'api-router-reload.test.mjs'].includes(basename(process.argv[1])));
const target = new URL('../lib/application/api-router/index.js', import.meta.url);
const create = 'function createApiRouter(input, options = {}) {';
const pin = 'const namespace = await read(file);';
const original = readFileSync(target, 'utf8');
for (const anchor of [create, pin]) assert.equal(original.split(anchor).length, 2, 'Unexpected router build: ' + anchor);
const source = original
  .replace(
    create,
    create +
      `
  const pending = [];
  function flush() {
    for (const resume of pending.splice(0, ${size})) resume();
    if (pending.length) setImmediate(flush);
  }`
  )
  .replace(
    pin,
    pin +
      `
  if (${size}) await new Promise(resolve => {
    if (pending.push(resolve) === 1) setImmediate(flush);
  });`
  );
let hits = 0;
registerHooks({
  load(url, context, next) {
    if (url !== target.href) return next(url, context);
    hits++;
    return { format: 'module', source, shortCircuit: true };
  }
});
process.once('exit', () => {
  console.log('ADMISSIONS', size, hits);
  if (!hits) process.exitCode = 1;
});

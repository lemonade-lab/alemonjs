// Node-only control for API hot reload. Each version loads four local ES modules.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

assert.ok(global.gc, 'run node --expose-gc');
const count = Number(process.argv[2] ?? 500);
assert.ok(Number.isSafeInteger(count) && count > 0);
const root = await mkdtemp(join(tmpdir(), 'esm-control-'));
try {
  const entry = pathToFileURL(join(root, 'entry.mjs'));
  const load = async i => {
    const query = '?__alemonjs_app_generation=' + i;
    await writeFile(join(root, 'v.mjs'), 'export const v=' + i);
    await writeFile(join(root, 'middleware.mjs'), "import {v} from './v.mjs" + query + "';export default c=>{c.v=v}");
    await writeFile(join(root, 'check.mjs'), "import {v} from './v.mjs" + query + "';export const GET=c=>c.v+'-'+v");
    await writeFile(
      entry,
      `import guard from './middleware.mjs${query}';import {GET} from './check.mjs${query}';export default ()=>{const c={};guard(c);return GET(c)}`
    );
    assert.equal((await import(entry.href + query)).default(), i + '-' + i);
  };
  for (let i = 0; i <= count; i++) {
    await load(i);
    if (i % Math.ceil(count / 5) && i !== count) continue;
    await tick();
    global.gc();
    await tick();
    global.gc();
    console.log(i, (process.memoryUsage().heapUsed / 1048576).toFixed(2), 'MiB');
  }
} finally {
  await rm(root, { recursive: true, force: true });
}

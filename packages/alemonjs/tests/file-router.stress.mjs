import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { performance } from 'node:perf_hooks';
import { shutdownLogger } from 'alemonjs';
import { createFileRouterFromFiles, discoverFiles } from 'alemonjs/router';
import { createTestApp } from 'alemonjs/testing';

after(() => shutdownLogger());

for (const size of [1000, 5000, 10000]) {
  test(size + ' cold and cached file misses still reach the final handler', { timeout: 180000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'alemon-file-stress-'));
    const app = createTestApp({ timeoutMs: 90000 });
    t.after(async () => {
      try {
        await app.dispose();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    const entry = join(root, 'index.js');
    await writeFile(entry, '');
    const dir = join(root, 'response');
    await mkdir(dir);
    const source = "export default { select: 'other', current(){ throw Error('unexpected match') } };";
    for (let start = 0; start < size; start += 32) {
      await Promise.all(
        Array.from({ length: Math.min(32, size - start) }, async (_, offset) => {
          const child = join(dir, 'd' + String(start + offset).padStart(5, '0'));
          await mkdir(child);
          await writeFile(join(child, 'res.js'), source);
        })
      );
    }
    const tail = join(dir, 'z');
    await mkdir(tail);
    await writeFile(join(tail, 'res.js'), "export default { select: 'message.create', current(event, next) { event.hits++; next() } };");
    const begin = performance.now();
    const files = discoverFiles(entry).sort((a, b) => (a.path < b.path ? -1 : 1));
    assert.equal(files.length, size + 1);
    await app.mount(createFileRouterFromFiles(files));
    const timings = { mount: performance.now() - begin };
    for (const phase of ['cold', 'warm1', 'warm2']) {
      const event = app.events.groupMessage({ userId: phase });
      event.hits = 0;
      const start = performance.now();
      const result = await app.dispatch(event);
      timings[phase] = performance.now() - start;
      assert.deepEqual(result.errors, []);
      assert.equal(event.hits, 1);
    }
    t.diagnostic(
      Object.entries(timings)
        .map(([phase, ms]) => phase + '=' + ms.toFixed(1) + 'ms')
        .join(' ')
    );
  });
}

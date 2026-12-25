import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getConfig, getCurrentAppName, shutdownLogger, withEventContext } from 'alemonjs';
import { createFileStore } from '@alemonjs/db';

test('plugin files stay in their configured directory', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'alemon-db-'));
  process.env.CFG_PATH = join(dir, 'alemon.config.yaml');
  t.after(async () => {
    getConfig().dispose();
    rmSync(dir, { recursive: true, force: true });
    await shutdownLogger();
  });
  getConfig().saveValue({ db: { filesDir: join(dir, 'files') } });
  const a = createFileStore('@group/a');
  const b = createFileStore('b');
  assert.throws(() => createFileStore(), /显式传入插件名称/);
  const inApp = (appName, run) => withEventContext({}, () => {}, run, { appName });
  assert.throws(() => inApp('../bad', () => createFileStore()), /无效的插件名称/);
  assert.throws(() => inApp('b', () => createFileStore('')), /无效的插件名称/);
  const bound = await inApp('@group/a', async () => {
    await Promise.resolve();
    assert.equal(getCurrentAppName(), '@group/a');
    return createFileStore();
  });
  assert.deepEqual(await a.readdir(), []);
  await a.writeFile('one/data', 'hello');
  await inApp('b', async () => {
    assert.equal(await createFileStore().exists('one/data'), false);
    assert.equal(await bound.readFile('one/data', 'utf8'), 'hello');
    assert.equal(await createFileStore('@group/a').readFile('one/data', 'utf8'), 'hello');
  });
  await a.appendFile('one/data', '!');
  assert.equal(await a.readFile('one/data', 'utf8'), 'hello!');
  assert.equal(await b.exists('one/data'), false);
  await a.rename('one/data', 'two/bin');
  assert.equal((await a.stat('two/bin')).size, 6);
  await a.unlink('two/bin');
  assert.equal(await a.exists('two/bin'), false);
  assert.throws(() => createFileStore('../a'));
  symlinkSync(dir, join(dir, 'files', '@group', 'a', 'outside'));
  for (const path of ['../file', '/tmp/file', 'C:\\file', 'outside/file', 'one/../../file', '']) {
    await assert.rejects(a.writeFile(path, 'no'));
  }
});

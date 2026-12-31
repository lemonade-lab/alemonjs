import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import YAML from 'yaml';
import { getConfig, shutdownLogger } from 'alemonjs';
import { readConfigFiles, writeConfigFiles } from '../lib/common/config-files.js';

test('only create a missing config on a non-empty write, but allow clearing existing files', async t => {
  const root = mkdtempSync(join(tmpdir(), 'alemon-create-'));
  const dir = join(root, 'nested');
  const main = join(dir, 'alemon.config.yaml');
  const previous = process.env.CFG_PATH;
  process.env.CFG_PATH = main;
  const cfg = getConfig();
  t.after(async () => {
    cfg.dispose();
    if (previous === undefined) delete process.env.CFG_PATH;
    else process.env.CFG_PATH = previous;
    rmSync(root, { recursive: true, force: true });
    await shutdownLogger();
  });

  assert.deepEqual(cfg.storedValue, {});
  cfg.onWatch(() => {});
  cfg.reload();
  cfg.saveValue({});
  cfg.saveValue({ ignored: undefined });
  writeConfigFiles(readConfigFiles(main), {}, '{}\n');
  assert.equal(existsSync(dir), false);

  cfg.saveValue({ enabled: false, count: 0 });
  assert.deepEqual(YAML.parse(readFileSync(main, 'utf8')), { enabled: false, count: 0 });
  if (process.platform !== 'win32') assert.equal(statSync(main).mode & 0o777, 0o600);
  cfg.saveValue({});
  assert.deepEqual(YAML.parse(readFileSync(main, 'utf8')), {});

  rmSync(main);
  const part = join(dir, 'alemon.config.demo.yaml');
  writeFileSync(part, 'demo: { count: 1 }\n');
  cfg.reload();
  assert.equal(cfg.storedValue.demo.count, 1);
  cfg.saveValue({ demo: { count: 2 } });
  assert.equal(YAML.parse(readFileSync(part, 'utf8')).demo.count, 2);
  assert.equal(existsSync(main), false);

  const stale = readConfigFiles(main);
  writeFileSync(main, '');
  assert.throws(() => writeConfigFiles(stale, { enabled: false }), /配置已更新/);
  assert.equal(readFileSync(main, 'utf8'), '');
});

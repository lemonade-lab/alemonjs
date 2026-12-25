import { consoleSession } from './console-session.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Koa from 'koa';
import YAML from 'yaml';
import { getConfig, shutdownLogger } from 'alemonjs';
import router from '../lib/application/runtime/http/routers/router.js';

test('fragment precedence, console transfers, write-back and live changes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'alemon-config-'));
  const main = (process.env.CFG_PATH = join(dir, 'alemon.config.yaml'));
  const part = join(dir, 'alemon.config.one.yaml');
  const override = join(dir, 'alemon.config.zz.yaml');
  const token = await consoleSession();
  writeFileSync(part, '# plugin\none: { token: original, list: [1,2] }\n');
  const cfg = getConfig();
  const server = new Koa().use(router.routes()).listen(0, '127.0.0.1');
  t.after(async () => {
    cfg.dispose();
    server.close();
    rmSync(dir, { recursive: true, force: true });
    await shutdownLogger();
  });
  await once(server, 'listening');
  assert.equal(cfg.value.one.token, 'original');
  writeFileSync(main, '# main\napps: [one,two]\none: { token: base, keep: true }\ntwo: { private: 42 }\n');
  writeFileSync(override, 'one: { list: [3] }\n');
  cfg.reload();
  assert.deepEqual(cfg.value.one, { token: 'original', keep: true, list: [3] });
  let revision = '';
  async function api(action, data, status = 200) {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/console/' + action, {
      method: data ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'X-Console-Revision': revision },
      body: JSON.stringify(data)
    });
    const body = await response.json();
    assert.equal(response.status, status, body.message);
    if (body.data?.revision) revision = body.data.revision;
    return body.data;
  }
  assert(!JSON.stringify(await api('state')).includes('original'));
  const backup = await api('export', { name: '' });
  assert.deepEqual(YAML.parse(backup.yaml), cfg.storedValue);
  const plugin = await api('export', { name: 'one' });
  assert.deepEqual(YAML.parse(plugin.yaml), { one: cfg.value.one });
  await api('import', { name: 'one', yaml: backup.yaml }, 400);
  await api('import', { name: '', yaml: 'language: invalid' }, 400);
  await api('import', { name: '', yaml: 'one: [' }, 400);
  await api('import', { name: 'one', yaml: 'one: { token: changed }' });
  assert.equal(cfg.value.one.token, 'changed');
  assert.match(readFileSync(part, 'utf8'), /# plugin/);
  assert.equal(YAML.parse(readFileSync(main, 'utf8')).one.token, 'base');
  await api('import', { name: '', yaml: backup.yaml });
  assert.equal(cfg.value.one.token, 'original');
  writeFileSync(override, 'one: { list: [4] }\nlanguage: en-US\n');
  await api('config', { language: 'zh-CN' }, 409);
  await api('state');
  await api('config', { language: 'zh-CN' });
  assert.equal(YAML.parse(readFileSync(override, 'utf8')).language, 'zh-CN');
  cfg.saveValue({ ...cfg.storedValue, one: { list: [5] } });
  assert.deepEqual(cfg.value.one, { list: [5] });
  assert.match(readFileSync(main, 'utf8'), /# main/);
  const watched = new Promise(resolve =>
    cfg.onWatch(v => {
      if (v.one.list[0] === 1) resolve();
    })
  );
  rmSync(override);
  await Promise.race([watched, new Promise((_, reject) => setTimeout(() => reject(Error('watch timeout')), 3000).unref())]);

  await api('state');
  await api('split', { name: '' }, 400);
  await api('merge', { name: 'processor' }, 400);
  await api('split', { name: 'unknown' }, 400);
  const two = join(dir, 'alemon.config.two.yaml');
  const before = structuredClone(cfg.storedValue);
  const split = await api('split', { name: 'two' });
  assert.deepEqual(split.apps.find(a => a.name === 'two').location, { main: false, fragments: ['alemon.config.two.yaml'] });
  assert.deepEqual(YAML.parse(readFileSync(two, 'utf8')), { two: before.two });
  assert.equal(YAML.parse(readFileSync(main, 'utf8')).two, undefined);
  assert.deepEqual(cfg.storedValue, before);
  await api('split', { name: 'two' }, 400);
  await api('merge', { name: 'two' });
  assert.equal(existsSync(two), false);
  assert.deepEqual(cfg.storedValue, before);

  writeFileSync(main, '# main\napps: ["@demo/game", two]\n"@demo/game":\n  nested: { keep: true, n: 1 }\n  list: [1, 2]\ntwo: { keep: 7 } # intact\n');
  writeFileSync(override, '"@demo/game": { nested: { n: 2 }, list: [3] }\nother: 42 # shared\n');
  await api('split', { name: '@demo/game' }, 409);
  await api('state');
  const scoped = join(dir, 'alemon.config.@demo.game.yaml');
  const expected = { nested: { keep: true, n: 2 }, list: [3] };
  await api('split', { name: '@demo/game' });
  assert.deepEqual(YAML.parse(readFileSync(scoped, 'utf8')), { '@demo/game': expected });
  assert.match(readFileSync(override, 'utf8'), /# shared/);
  assert.deepEqual(YAML.parse(readFileSync(override, 'utf8')), { other: 42 });
  assert.match(readFileSync(main, 'utf8'), /# intact/);
  await api('merge', { name: '@demo/game' });
  assert.equal(existsSync(scoped), false);
  assert.deepEqual(cfg.storedValue['@demo/game'], expected);
  assert.deepEqual(cfg.storedValue.apps, ['@demo/game', 'two']);
  assert.deepEqual(cfg.storedValue.two, { keep: 7 });

  // A conflicting target must never remove the original section.
  const original = readFileSync(main, 'utf8');
  mkdirSync(scoped);
  await api('split', { name: '@demo/game' }, 400);
  assert.equal(readFileSync(main, 'utf8'), original);
  rmSync(scoped, { recursive: true });
  // An existing target may already have overrides or unrelated settings.
  writeFileSync(scoped, '"@demo/game": { nested: { n: 9 } }\notherPlugin: true # keep\n');
  await api('state');
  const merged = { nested: { keep: true, n: 9 }, list: [3] };
  await api('split', { name: '@demo/game' });
  assert.deepEqual(cfg.storedValue['@demo/game'], merged);
  assert.deepEqual(YAML.parse(readFileSync(scoped, 'utf8')), { '@demo/game': merged, otherPlugin: true });
  await api('merge', { name: '@demo/game' });
  assert.deepEqual(YAML.parse(readFileSync(scoped, 'utf8')), { otherPlugin: true });
  assert.match(readFileSync(scoped, 'utf8'), /# keep/);
  assert.deepEqual(YAML.parse(readFileSync(main, 'utf8'))['@demo/game'], merged);

  writeFileSync(main, 'apps: [two]\ndefaults: &shared { n: 3 }\ntwo: *shared\n');
  await api('state');
  await api('split', { name: 'two' }, 400);
  assert.equal(existsSync(two), false);
  assert.match(readFileSync(main, 'utf8'), /two: \*shared/);

  // Batch operations must roll back earlier destinations if a later file cannot be created.
  const alpha = join(dir, 'alemon.config.alpha.yaml');
  const beta = join(dir, 'alemon.config.beta.yaml');
  const shared = join(dir, 'alemon.config.shared.yaml');
  const source =
    'apps: { alpha: true, beta: false, gamma: true, empty: true }\nalpha: { keep: 7, n: 1 }\nbeta: { count: 2 }\ngamma: { keep: true } # unchanged\n';
  writeFileSync(main, source);
  writeFileSync(shared, 'alpha: { n: 4 }\nother: 42 # unrelated\n');
  await api('state');
  const batch = { names: ['alpha', 'beta'] };
  for (const body of [{ names: [] }, { names: ['alpha', 'alpha'] }, { names: ['alpha', 'empty'] }, { all: true }, { ...batch, name: 'gamma' }]) {
    await api('split', body, 400);
  }
  await api('merge', { all: true, names: ['alpha'] }, 400);
  mkdirSync(beta);
  await api('split', batch, 400);
  assert.equal(existsSync(alpha), false);
  assert.equal(readFileSync(main, 'utf8'), source);
  assert.match(readFileSync(shared, 'utf8'), /alpha:/);
  rmSync(beta, { recursive: true });
  const result = await api('split', batch);
  assert.equal(result.movedCount, 2);
  assert.deepEqual(YAML.parse(readFileSync(alpha, 'utf8')), { alpha: { keep: 7, n: 4 } });
  assert.deepEqual(YAML.parse(readFileSync(beta, 'utf8')), { beta: { count: 2 } });
  assert.deepEqual(YAML.parse(readFileSync(shared, 'utf8')), { other: 42 });
  const remaining = YAML.parse(readFileSync(main, 'utf8'));
  assert.deepEqual(Object.keys(remaining), ['apps', 'gamma']);
  assert.equal(remaining.apps.beta, false);
  // Export only the selected business sections, and preview mixed imports without writes.
  const exported = await api('export', batch);
  assert.deepEqual(YAML.parse(exported.yaml), { alpha: { keep: 7, n: 4 }, beta: { count: 2 } });
  const mixed =
    'language: invalid\napps: []\nalpha: { n: 99 }\nbeta: { count: 17 }\ngamma: { keep: false }\nempty: { new: true }\nunknown: { token: hidden }\n';
  const mainBefore = readFileSync(main, 'utf8');
  const alphaBefore = readFileSync(alpha, 'utf8');
  assert.deepEqual(await api('import-preview', { yaml: mixed }), { names: ['alpha', 'beta', 'gamma', 'empty'] });
  await api('import-preview', { yaml: 'alpha: [' }, 400);
  for (const invalid of [{ names: [] }, { names: ['alpha', 'alpha'] }, { names: ['alpha', 'unknown'] }, { names: ['apps'] }, { name: '', ...batch }]) {
    await api('export', invalid, 400);
    await api('import', { ...invalid, yaml: mixed }, 400);
  }
  await api('import', { ...batch, yaml: 'alpha: { n: 8 }' }, 400);
  assert.equal(readFileSync(alpha, 'utf8'), alphaBefore);
  await api('import', { ...batch, yaml: mixed });
  assert.deepEqual(cfg.storedValue.alpha, { keep: 7, n: 99 });
  assert.deepEqual(cfg.storedValue.beta, { count: 17 });
  assert.equal(readFileSync(main, 'utf8'), mainBefore);
  assert.equal(cfg.storedValue.unknown, undefined);
  assert.equal(cfg.storedValue.empty, undefined);
  await api('import', { ...batch, yaml: exported.yaml });
  assert.deepEqual(cfg.storedValue.alpha, { keep: 7, n: 4 });
  assert.deepEqual(cfg.storedValue.beta, { count: 2 });
  const effective = structuredClone(cfg.storedValue);
  writeFileSync(shared, 'other: 42 # unrelated\n');
  await api('state');
  await api('split', { name: 'gamma' });
  const gamma = join(dir, 'alemon.config.gamma.yaml');
  const untouched = readFileSync(gamma, 'utf8');
  await api('merge', { names: [] }, 400);
  await api('merge', { names: ['alpha', 'empty'] }, 400);
  assert.equal((await api('merge', batch)).movedCount, 2);
  assert.equal(existsSync(alpha), false);
  assert.equal(existsSync(beta), false);
  assert.equal(readFileSync(gamma, 'utf8'), untouched);
  const partial = YAML.parse(readFileSync(main, 'utf8'));
  assert.deepEqual(partial.alpha, effective.alpha);
  assert.deepEqual(partial.beta, effective.beta);
  assert.equal(partial.gamma, undefined);
  assert.deepEqual(cfg.storedValue, effective);
  await api('split', batch);
  assert.equal((await api('merge', { all: true })).movedCount, 3);
  assert.equal(existsSync(alpha), false);
  assert.equal(existsSync(beta), false);
  assert.equal(existsSync(join(dir, 'alemon.config.gamma.yaml')), false);
  assert.deepEqual(cfg.storedValue, effective);
  assert.match(readFileSync(main, 'utf8'), /# unchanged/);
  assert.match(readFileSync(shared, 'utf8'), /# unrelated/);
  await api('merge', { all: true }, 400);
});

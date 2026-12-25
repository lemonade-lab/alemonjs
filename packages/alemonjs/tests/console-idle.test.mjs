import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import module from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'console-idle-'));
process.env.CFG_PATH = join(dir, 'bot.yaml');
const loaded = new Set();
const hooks = module.registerHooks?.({
  resolve(name, context, next) {
    if (['./render.js', '@napi-rs/canvas', 'image-size'].includes(name) && context.parentURL?.includes('/runtime/console/')) loaded.add(name);
    return next(name, context);
  }
});
const { getConfig, shutdownLogger } = await import('alemonjs');
await import('../lib/application/runtime/http/routers/router.js');
const { composeBlocks } = await import('../lib/application/runtime/console/blocks.js');
const { startFlows, stopFlows, onFlowMessage } = await import('../lib/application/runtime/console/workflow.js');
const { saveFlows, flows, activeFlows } = await import('../lib/application/runtime/console/workflow-store.js');
after(async () => {
  hooks?.deregister();
  stopFlows();
  getConfig().dispose();
  rmSync(dir, { recursive: true, force: true });
  await shutdownLogger();
});

test('load the renderer for canvas blocks and inspect dimensions only for bitmap layers', { skip: !hooks }, async () => {
  const preview = { remaining: 1000000 };
  await composeBlocks([{ type: 'text', text: 'hello' }], {}, { preview });
  assert.deepEqual([...loaded], []);
  const canvas = { width: 200, height: 100, background: '#ffffff', layers: [{ type: 'box', color: '#abcdef', x: 0, y: 0, width: 50, height: 50, radius: 0 }] };
  const result = await composeBlocks([{ type: 'canvas', canvas }], {}, { preview });
  assert.deepEqual([...loaded], ['./render.js', '@napi-rs/canvas']);
  const png = Buffer.from(result.parts[0].value, 'base64');
  canvas.layers = [{ type: 'image', x: 0, y: 0, width: 100, height: 100, asset: '@avatar', fit: 'cover', radius: 0 }];
  await composeBlocks([{ type: 'canvas', canvas }], {}, { preview, avatar: async () => png });
  assert(loaded.has('image-size'));
});

test('workflow scheduling follows enabled timers, refresh, invalid files and shutdown', t => {
  const message = {
    id: 'msg',
    name: 'message',
    enabled: true,
    steps: [{ kind: 'send', text: 'hello' }],
    trigger: { kind: 'message', match: 'exact', text: 'hey' }
  };
  const timer = {
    ...message,
    id: 'timer',
    trigger: { kind: 'timer', days: [(new Date().getDay() + 2) % 7], at: '00:00', target: { scope: 'group', targetId: 'id', platform: 'test', botId: 'b' } }
  };
  const off = { ...timer, enabled: false };
  const pending = new Set();
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    const handle = { fn, ms, unref() {} };
    pending.add(handle);
    return handle;
  });
  t.mock.method(globalThis, 'clearTimeout', handle => pending.delete(handle));
  startFlows();
  assert.equal(pending.size, 0);
  let reads = 0;
  const noContext = {
    get MessageText() {
      reads++;
      return 'hey';
    }
  };
  assert.equal(onFlowMessage(noContext, 'message.create'), undefined);
  assert.equal(reads, 0);
  saveFlows([off, message]);
  assert.equal(pending.size, 0);
  assert.equal(activeFlows('message').length, 1);
  assert.equal(activeFlows('join').length, 0);
  saveFlows([timer]);
  assert.equal(pending.size, 1);
  assert.equal(activeFlows('message').length, 0);
  const [first] = pending;
  assert(first.ms > 0 && first.ms <= 60000);
  flows(true);
  assert(pending.has(first));
  pending.delete(first);
  first.fn();
  assert.equal(pending.size, 1);
  saveFlows([off]);
  assert.equal(pending.size, 0);
  saveFlows([timer]);
  assert.equal(pending.size, 1);
  writeFileSync(process.env.CFG_PATH + '.console/workflows.json', 'invalid');
  assert.throws(() => flows(true), /已暂停/);
  assert.equal(pending.size, 0);
  saveFlows([timer]);
  stopFlows();
  assert.equal(pending.size, 0);
  saveFlows([message, timer]);
  assert.equal(pending.size, 0);
});

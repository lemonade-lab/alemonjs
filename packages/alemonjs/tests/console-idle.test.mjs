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
after(async () => {
  hooks?.deregister();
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

test('in-flight webhooks and selected replies cannot cross a runtime handover', async () => {
  const { registerPanelRuntime } = await import('alemonjs/panel');
  const { openWebhook, intercept } = await import('../lib/application/runtime/panel-runtime.js');
  let sends = 0;
  const handlers = {
    beforeDispatch: () => ({
      run: async () => {
        sends++;
      }
    }),
    beforeResponse() {},
    webhookDigest: () => Buffer.alloc(64),
    webhook() {
      sends++;
      return true;
    }
  };
  const release = registerPanelRuntime(handlers);
  const request = openWebhook('a');
  const selected = intercept('beforeDispatch', {}, 'member.add');
  assert.equal(request.digest().length, 64);
  release();
  const stop = registerPanelRuntime(handlers);
  try {
    release();
    assert.equal(request.digest(), undefined);
    assert.equal(request.receive({}), false);
    await selected.run();
    assert.equal(sends, 0);
    assert.equal(openWebhook('a').receive({}), true);
    assert.equal(sends, 1);
  } finally {
    stop();
  }
});

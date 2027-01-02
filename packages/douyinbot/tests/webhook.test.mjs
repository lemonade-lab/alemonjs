import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('signed webhook retries failed deliveries and suppresses simultaneous duplicates', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'douyinbot-test-'));
  process.env.CFG_PATH = join(dir, 'alemon.config.yaml');
  writeFileSync(process.env.CFG_PATH, JSON.stringify({ douyinbot: { client_key: 'test', client_secret: 'secret', callback: { port: 0 } } }));
  globalThis.__platform_bootstrap_loaded = true;
  process.env.__ALEMON_IPC = '1';
  let fail = true;
  let delivered = 0;
  process.send = message => {
    if (message.type === 'ipc:data') {
      if (fail) throw Error('transport unavailable');
      delivered++;
    }
    return true;
  };
  let server;
  const listen = Server.prototype.listen;
  t.mock.method(Server.prototype, 'listen', function (...args) {
    server = listen.apply(this, args);
    return server;
  });
  const { default: main } = await import('../lib/index.js');
  const { getConfig, shutdownLogger } = await import('alemonjs');
  t.after(async () => {
    server?.close();
    getConfig().dispose();
    await shutdownLogger();
    rmSync(dir, { recursive: true, force: true });
  });
  main();
  await once(server, 'listening');
  const post = async (content, id = 'same', event = 'im_receive_msg') => {
    const body = JSON.stringify({ client_key: 'test', from_user_id: 'user', event, content });
    const signature = createHash('sha1').update('secret').update(body).digest('hex');
    const response = await fetch(`http://127.0.0.1:${server.address().port}/callbacks/douyinbot`, {
      method: 'POST', body, headers: { 'x-douyin-signature': signature, 'msg-id': id }
    });
    await response.text();
    return response.status;
  };
  const content = { text: { content: 'hello' }, server_message_id: 'm' };
  assert.equal(await post('{'), 400);
  assert.equal(await post(content), 503);
  fail = false;
  const results = await Promise.all(Array.from({ length: 16 }, () => post(content)));
  assert.ok(results.every(status => status === 200));
  assert.equal(delivered, 1);
  assert.equal(await post({ ...content, im_group_id: 'g' }, 'group', 'im_group_receive_msg'), 200);
  assert.equal(delivered, 2);
});

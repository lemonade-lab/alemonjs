import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import { ContextStorage, TokenStorage, WeChatClient } from '../../packages/wechat-clawbot/src/client.ts';
import { DEFAULT_CONFIG } from '../../packages/wechat-clawbot/src/config.ts';
import { register } from '../../packages/wechat-clawbot/src/register.ts';

test('ClawBot re-login resumes polling on the confirmed account and stop cancels an outstanding QR request', { timeout: 5000 }, async t => {
  // Only use in-memory credentials and IPC. No real QR request or account storage.
  const previousSend = process.send;
  const previousIPC = process.env.__ALEMON_IPC;
  const interval = DEFAULT_CONFIG.qr_poll_interval;
  const listeners = new Set(process.listeners('message'));
  process.env.__ALEMON_IPC = '1';
  process.send = () => true;
  DEFAULT_CONFIG.qr_poll_interval = 1;
  t.after(() => {
    DEFAULT_CONFIG.qr_poll_interval = interval;
    if (previousSend) process.send = previousSend;
    else delete process.send;
    if (previousIPC === undefined) delete process.env.__ALEMON_IPC;
    else process.env.__ALEMON_IPC = previousIPC;
    for (const listener of process.listeners('message')) {
      if (!listeners.has(listener)) process.off('message', listener);
    }
  });
  const saved = [], errors = [];
  const logger = { info() {}, warn() {}, debug() {}, error(...args) { errors.push(args[0]); } };
  t.mock.method(TokenStorage.prototype, 'load', async () => ({ userId: 'old', accountId: 'old', token: 'fake' }));
  t.mock.method(ContextStorage.prototype, 'load', async () => ({ syncBuf: '', contextToken: 'old-context' }));
  t.mock.method(TokenStorage.prototype, 'delete', async () => {});
  t.mock.method(TokenStorage.prototype, 'save', async value => { saved.push(value.accountId); });
  const c = new WeChatClient({ logger });
  let polls = 0;
  const next = Promise.withResolvers();
  const qr = Promise.withResolvers();
  c.getQRCode = async () => ({ qrcode: 'fixture', qrcode_img_content: 'fixture' });
  c.pollQRStatus = async () => ({ status: 'confirmed', ilink_bot_id: 'new', ilink_user_id: 'user', bot_token: 'new-token' });
  c.getUpdates = async (_cursor, signal) => {
    if (++polls === 1) throw Object.assign(Error('expired'), { errcode: -14 });
    next.resolve(signal);
    return new Promise(resolve => signal.addEventListener('abort', () => resolve({})));
  };
  const platform = register(c, logger);
  t.after(() => platform.stop());
  const active = await next.promise;
  assert.deepEqual(saved, ['new']);
  assert.equal(c.token, 'new-token');
  assert.equal(c.getContextToken(), '');
  assert.equal(polls, 2);
  platform.stop();
  assert.equal(active.aborted, true);

  t.mock.method(TokenStorage.prototype, 'load', async () => undefined);
  const other = new WeChatClient({ logger });
  const pending = Promise.withResolvers();
  other.getQRCode = async signal => {
    qr.resolve(signal);
    return pending.promise;
  };
  other.pollQRStatus = async () => { throw Error('stale login'); };
  const second = register(other, logger);
  const waiting = await qr.promise;
  second.stop();
  assert.equal(waiting.aborted, true);
  pending.resolve({ qrcode: 'old', qrcode_img_content: 'expired' });
  await flush();
  assert.deepEqual(errors, ['Session expired (token invalid):']);
});

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ResultCode, shutdownLogger } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
import { register } from '../lib/register.js';
import { QQBotAPI } from '../lib/sdk/api.js';

const mediaDirectory = mkdtempSync(join(tmpdir(), 'qq-uploads-'));
const app = createTestApp({ config: { 'qq-bot': { app_id: 'app' } } });
const group = { scope: 'group', targetId: 'g', BotId: 'app' };
const base = { type: 'image', data: 'YQ==' };
let uploads = 0;
let sends = 0;
let failure;
let chunks = 0;
let ttl = 300;
let lastBody;
let replaceFile = false;
const make = async () => {
  const client = new QQBotAPI({ app_id: 'app' });
  const hashFile = client.getMediaFileHashes.bind(client);
  client.getMediaFileHashes = async path => {
    const result = await hashFile(path);
    if (replaceFile) writeFileSync(path, 'after!');
    return result;
  };
  client.on = () => client;
  client.postRichMediaByGroup = client.postRichMediaByUser = client.postChunkedRichMedia = (input, body) => {
    if (input.data) chunks++;
    const id = ++uploads;
    lastBody = body;
    if (failure === 'sync') throw Error('rejected');
    return new Promise(resolve => setImmediate(resolve)).then(() => {
      if (failure) throw Error('unavailable');
      return { file_info: 'file-' + id, file_uuid: 'uuid-' + id, ttl, id: body?.srv_send_msg ? 'sent-' + ++sends : undefined };
    });
  };
  client.groupOpenMessages = async () => ({ id: 'sent-' + ++sends });
  const { value: adapter } = await app.runHandler(
    () => register(client, { botId: 'app', mediaDirectory, cbp: { send() {}, onactions() {}, onapis() {} } }),
    app.events.groupMessage({ platform: 'qq-bot', botId: 'app', groupId: 'g' })
  );
  return (params = {}, target = group, action = 'media.upload') => new Promise((resolve, reject) => {
    adapter.onAction({ action, payload: { target, params: { ...base, ...params } } }, results => resolve(results[0])).catch(reject);
  });
};
const burst = (n, run) => Promise.all(Array.from({ length: n }, () => run()));
try {
  const request = await make();
  const results = await burst(32, () => request());
  assert.equal(uploads, 1);
  assert(results.every(r => r.code === ResultCode.Ok && r.data.fileId === 'file-1'));
  assert.notEqual(results[0].data, results[1].data);
  assert.equal((await request()).data.reused, true);
  const other = await make();
  const separate = await Promise.all([
    other(), request({}, { ...group, scope: 'c2c' }), request({}, { ...group, targetId: 'second' }),
    request({ name: 'x' }), request({ type: 'audio' }), request({ data: 'Yg==' }), request({ data: undefined, url: 'YQ==' })
  ]);
  assert.equal(new Set(separate.map(r => r.data.fileId)).size, 7);
  assert.equal(uploads, 8);
  const direct = await burst(4, () => request({ send: true }));
  assert.equal(new Set(direct.map(r => r.data.messageId)).size, 4);
  assert.equal(uploads, 12);
  const messages = await burst(4, () => request({ name: 'send' }, group, 'media.send'));
  assert(messages.every(r => r.code === ResultCode.Ok));
  assert.equal(uploads, 13);
  assert.equal(sends, 8);
  for (const kind of ['sync', 'async']) {
    const before = uploads;
    failure = kind;
    const errors = await burst(4, () => request({ name: kind }));
    assert(errors.every(r => r.code === ResultCode.Fail));
    assert.equal(uploads, before + 1);
    failure = undefined;
    assert.equal((await request({ name: kind })).code, ResultCode.Ok);
    assert.equal(uploads, before + 2);
  }
  const large = { data: Buffer.alloc(5 * 1024 * 1024).toString('base64') };
  const chunked = await burst(3, () => request(large));
  assert.equal(chunks, 1);
  assert.equal(new Set(chunked.map(r => r.data.fileId)).size, 1);
  await burst(2, () => request({ ...large, send: true }));
  assert.equal(chunks, 3);
  assert.equal(sends, 10);
  const filePath = join(mediaDirectory, 'local.png');
  writeFileSync(filePath, Buffer.from('local'));
  const local = await request({ data: undefined, filePath });
  assert.equal(local.code, ResultCode.Ok);
  assert.equal(lastBody.file_data, 'base64://bG9jYWw=');
  assert.equal(lastBody.file_name, 'local.png');
  const count = uploads;
  writeFileSync(filePath, 'before');
  replaceFile = true;
  assert.equal((await request({ data: undefined, filePath })).code, ResultCode.Fail);
  assert.equal(uploads, count);
  replaceFile = false;
  assert.equal((await request({ data: undefined, filePath })).code, ResultCode.Ok);
  assert.equal(uploads, count + 1);
  ttl = undefined;
  const before = uploads;
  await burst(4, () => request({ name: 'no-ttl' }));
  await request({ name: 'no-ttl' });
  assert.equal(uploads, before + 2, 'a receipt without TTL only shares the in-flight operation');
  console.log('Verified concurrent upload isolation, independent sends and recovery.');
} finally {
  await app.dispose();
  await shutdownLogger();
  rmSync(mediaDirectory, { recursive: true, force: true });
}

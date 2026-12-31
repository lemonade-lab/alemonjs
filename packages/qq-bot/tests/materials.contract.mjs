import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import axios from 'axios';
import { createTestApp } from 'alemonjs/testing';
import { Format, Media, MessageDirect, useMedia, useMessage, ResultCode, shutdownLogger } from 'alemonjs';
import { createAxiosInstance, requestQQ } from '../lib/sdk/instance.js';
import { QQBotAPI } from '../lib/sdk/api.js';
import { register } from '../lib/register.js';
import { QQImageMaterials } from '../lib/materials.js';

const directory = mkdtempSync(join(tmpdir(), 'qq-materials-'));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXa8AAAAASUVORK5CYII=', 'base64');
const path = join(directory, 'chart.png');
writeFileSync(path, png);
const md5 = createHash('md5').update(png).digest('hex');
const records = [];
const images = new Map();
let count = 0;
let mode = '';
let origin;
const server = createServer(async (req, res) => {
  res.setHeader('Connection', 'close');
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  const url = new URL(req.url, 'http://localhost');
  const body = req.method === 'PUT' ? bytes : bytes.length ? JSON.parse(bytes.toString()) : undefined;
  records.push({ method: req.method, path: url.pathname, body, headers: req.headers, cursor: url.searchParams.get('cursor') });
  const json = (data, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(data));
  };
  if (url.pathname === '/source.png') {
    assert.equal(req.headers.authorization, undefined);
    res.writeHead(200, { 'content-type': 'image/png' });
    return res.end(png);
  }
  if (url.pathname === '/v2/media-images/prepare') {
    if (mode === 'quota' || mode === 'quota-controls') return json({ code: 40035007, message: 'quota full' }, 400);
    assert.equal(body.file_size, png.length);
    assert.equal(body.md5, md5);
    assert.equal(body.sha1, createHash('sha1').update(png).digest('hex'));
    return json({ upload_id: `upload-${++count}`, presigned_url: `${origin}/binary`, expires_in: 3600 });
  }
  if (url.pathname === '/binary') {
    assert.deepEqual(bytes, png);
    assert.equal(req.headers['content-type'], 'image/png');
    assert.equal(req.headers.authorization, undefined, 'API credentials must not reach the signed upload URL');
    if (mode === 'put-fail') {
      res.writeHead(503);
      return res.end();
    }
    res.writeHead(200, { etag: `"${mode === 'bad-etag' ? '0'.repeat(32) : md5}"` });
    return res.end();
  }
  if (url.pathname === '/v2/media-images/complete') {
    assert.equal(body.md5, md5);
    if (mode === 'complete-fail') return json({ code: 40035006, message: 'completion failed' }, 500);
    const item = { image_id: `image-${count}`, url: `qqbot-media://image/v1/token-${count}`, ttl: '7776000', preview_url: 'https://temporary.invalid/private' };
    images.set(item.image_id, item);
    return json(item);
  }
  if (url.pathname === '/v2/media-images') return json({ images: [...images.values()], next_cursor: '', total: images.size });
  if (req.method === 'DELETE') {
    images.delete(url.pathname.split('/')[3]);
    return json({});
  }
  if (['/v2/groups/g/files', '/v2/users/u/files'].includes(url.pathname)) return json({ file_info: 'native-file', ttl: 3600, file_uuid: 'uuid' });
  if (['/v2/groups/g/messages', '/v2/users/u/messages'].includes(url.pathname)) {
    if (mode === 'disconnect') return req.socket.destroy();
    if (mode === 'timeout') return;
    if (mode === 'denied') return json({ code: 304057, message: 'keyboard requires markdown' }, 400);
    if (mode === 'quota-controls' && body.keyboard) return json({ code: 999, message: 'send failed' }, 500);
    if (mode === 'no-md-buttons' && body.msg_type === 2 && body.keyboard) return json({ code: 4000, message: 'msg_type 2 does not support keyboard' }, 400);
    if (mode === 'ambiguous') return json({ code: 4000, message: 'invalid keyboard' }, 400);
    if (mode === 'server-code') return json({ code: 50000001, message: 'keyboard requires markdown' }, 503);
    if (mode === 'unavailable') return json({ code: 4000, message: 'keyboard requires markdown' }, 503);
    if (mode === 'accepted-id') return json({ code: 4000, message: 'keyboard requires markdown', id: 'maybe-sent' }, 400);
    if ((mode === 'restrict' || mode === 'reject-both') && body.keyboard && (body.msg_type !== 2 || mode === 'reject-both'))
      return json({ code: 4000, message: 'keyboard is only supported for markdown messages' }, 400);
    if (mode === 'ambiguous-transfer') return json({ code: 40034004 }, 503);
    if (mode === 'expired-once') {
      mode = '';
      return json({ code: 40035009 }, 400);
    }
    if (mode === 'receipt-expired') return json({ code: 40035009, id: 'already-sent' }, 400);
    if (mode === 'transfer-once') {
      mode = '';
      return json({ code: 40034004, message: 'transfer failed' }, 400);
    }
    if (mode === 'expired') return json({ code: 40035009, message: 'Expired reference' }, 400);
    if (mode === 'send-fail') return json({ code: 999, message: 'sending failed' }, 500);
    return json({ id: 'message', timestamp: '1' });
  }
  json({ error: url.pathname }, 404);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
origin = `http://127.0.0.1:${server.address().port}`;
const client = new QQBotAPI({ app_id: 'app' });
client.on = () => client;
const local = axios.create({ baseURL: origin, proxy: false, headers: { Authorization: 'QQBot TEST_ONLY' } });
client.groupService = options =>
  requestQQ(() => createAxiosInstance(local, { ...options, timeout: mode === 'timeout' && options.url.endsWith('/messages') ? 100 : 5000 }));
const app = createTestApp({ config: { 'qq-bot': { app_id: 'app' } } });
const adapter = await app.runHandler(
  () => register(client, { botId: 'app', mediaDirectory: directory, cbp: { send() {}, onactions() {}, onapis() {} } }),
  app.events.groupMessage()
);
for (const action of [
  'media.resource.stats',
  'media.resource.releaseScope',
  'media.resource.renewScope',
  'media.resource.upload',
  'media.resource.resolve',
  'media.resource.list',
  'media.resource.delete',
  'media.resource.capabilities',
  'message.send.target',
  'message.send.user',
  'message.send.channel',
  'message.send'
]) {
  app.actions.on(
    action,
    request =>
      new Promise(resolve => {
        void adapter.value.onAction(request, resolve);
      })
  );
}
const event = () => app.events.groupMessage({ platform: 'qq-bot', botId: 'app', groupId: 'g' });
const format = image => Format.create().addMarkdown(Format.createMarkdown().addBlockquote(Format.createMarkdown().addText('report').addImage(image))).value;
try {
  const first = await app.runHandler(async e => useMessage(e)[0].send(format(Media.image({ filePath: path }))), event());
  assert.equal(first.value[0].code, ResultCode.Ok);
  const resource = first.value[0].media.resources[0];
  assert.equal(resource.usage, 'markdown');
  assert.equal(resource.owner.botId, 'app');
  assert.equal(resource.expiration.mode, 'sliding');
  assert.equal(resource.expiration.windowSeconds, 7776000);
  const inventory = raw => new QQImageMaterials({ groupService: async () => raw }, '').list();
  for (const total of [0, '0']) {
    const empty = await inventory({ total, images: null });
    assert.equal(empty.Total, 0);
    assert.deepEqual(empty.Items, []);
  }
  for (const total of [null, undefined, false, [], '', ' ', '1.2', '1e2', '0x10', '-1', '42x', '9007199254740992', -1, 0.5]) {
    await assert.rejects(inventory({ total, images: [] }), /inventory/);
  }
  {
    const seconds = Math.floor(Date.now() / 1000);
    const image = id => ({ image_id: 'batch_' + id, url: 'qqbot-media://image/v1/' + id, created_at: seconds - 5000, expires_at: seconds + 3600 });
    const good = image('good'),
      bad = image('bad');
    let failed = false,
      reads = 0;
    const batch = new QQImageMaterials(
      {
        groupService: async () => {
          reads++;
          if (failed) throw new Error('offline');
          return { images: [good, bad], total: 2 };
        }
      },
      'batch',
      directory
    );
    const format = url => [
      {
        type: 'Markdown',
        value: [
          { type: 'MD.image', value: good.url },
          { type: 'MD.blockquote', value: [{ type: 'MD.image', value: url }] }
        ]
      }
    ];
    try {
      await batch.gc.verifyReferences([good.url, bad.url]);
      bad.expires_at = seconds - 1;
      const before = reads;
      await batch.forgetExpired(format(bad.url));
      assert.equal(reads, before + 1);
      await batch.gc.verifyReferences([good.url]);
      await assert.rejects(batch.gc.verifyReferences([bad.url]), { code: 'MEDIA_EXPIRED' });
      await batch.forgetExpired(format('https://example.invalid/image.png'));
      await batch.gc.verifyReferences([good.url]);
      failed = true;
      await batch.forgetExpired(format(bad.url));
      await batch.gc.verifyReferences([good.url]);
      assert.equal(batch.gc.stats().resourceVerifyFailed, 1);
    } finally {
      batch.gc.close();
    }
  }
  const sample = { image_id: 'app_1', url: 'qqbot-media://image/v1/sample' };
  for (const [reason, pages] of [
    ['INVALID_TOTAL', [{ total: 'bad' }]],
    ['INVALID_ITEMS', [{ total: 1, images: null }]],
    ['INVALID_ITEM', [{ total: 1, images: [{}] }]],
    ['PAGE_OVERFLOW', [{ total: 0, images: [sample] }]],
    ['INVALID_CURSOR', [{ total: 2, images: [sample], next_cursor: 123 }]],
    ['INCOMPLETE_PAGE', [{ total: 2, images: [sample] }]],
    [
      'REPEATED_CURSOR',
      [
        { total: 3, images: [sample], next_cursor: 'private-cursor' },
        { total: 3, images: [sample], next_cursor: 'private-cursor' }
      ]
    ],
    [
      'TOTAL_CHANGED',
      [
        { total: 2, images: [sample], next_cursor: 'private-cursor' },
        { total: 1, images: [sample] }
      ]
    ]
  ]) {
    const probe = new QQImageMaterials({ groupService: async () => pages.shift() }, 'test-' + reason, directory);
    try {
      assert.equal(await probe.gc.collect('emergency'), 0);
      const snapshot = probe.gc.stats();
      assert.equal(snapshot.lastInventoryFailure, reason);
      assert.equal(snapshot.inventoryFailures[reason], 1);
      assert.equal(snapshot.estimatedUsed, undefined);
      assert.equal(snapshot.deleteAttempts, 0);
      assert(!JSON.stringify(snapshot).includes('private-cursor'));
    } finally {
      probe.gc.close();
    }
  }
  const page = await inventory({ total: '1', images: [{ ...sample, created_at: '1800000000', expires_at: '1807776000' }] });
  assert.equal(page.Total, 1);
  assert.equal(page.Items[0].createdAt, 1800000000000);
  assert.equal(page.Items[0].expiration.expiresAt, 1807776000000);
  const invalidDates = await inventory({ total: 1, images: [{ ...sample, created_at: '9007199254740991', expires_at: '1.5', ttl: '-1' }] });
  assert.equal(invalidDates.Items[0].createdAt, undefined);
  assert.deepEqual(invalidDates.Items[0].expiration, { mode: 'sliding' });
  assert.equal(resource.expiration.expiresAt, undefined, 'Do not invent a fixed expiry for a sliding resource');
  assert(!JSON.stringify(resource).includes('temporary.invalid'));
  assert(records.some(row => row.path.endsWith('/messages') && row.body.markdown.content.includes(resource.reference)));
  let prepared = records.filter(row => row.path.endsWith('/prepare')).length;
  mode = 'send-fail';
  const failed = await app.runHandler(async e => useMessage(e)[0].send(format(Media.image({ filePath: path }))), event());
  assert.equal(failed.value[0].code, ResultCode.Fail);
  assert.equal(failed.value[0].media.stage, 'send');
  assert.equal(records.filter(row => row.path.endsWith('/prepare')).length, prepared);
  mode = '';
  const retry = await app.runHandler(async e => useMessage(e)[0].send(format(failed.value[0].media.resources[0])), event());
  assert.equal(retry.value[0].code, ResultCode.Ok);
  assert.equal(records.filter(row => row.path.endsWith('/prepare')).length, prepared);
  // Public hook -> action transport -> registered QQ adapter -> loopback HTTP.
  const run = async handler => {
    const result = await app.runHandler(handler, event());
    assert.deepEqual(result.errors, []);
    return result.value;
  };
  const bubble = Format.create().addText('菜单').addImage(resource);
  const original = structuredClone(bubble.value);
  const beforeInspect = records.length;
  // Legacy unstructured inputs must not bypass limits or drop an attachment.
  for (const legacy of [
    Format.create().addImage(png).addImage('https://example.org/other.png'),
    Format.create().addImage(png).addMarkdown(Format.createMarkdown().addImage('https://example.org/inline.png'))
  ]) {
    const check = await run(e => useMessage(e)[0].inspect(legacy));
    assert.equal(check.supported, false);
    for (const params of [legacy.value, { format: legacy, strategy: 'auto' }, { format: legacy, strategy: 'fallback' }]) {
      const [rejected] = await run(e => useMessage(e)[0].send(params));
      assert.equal(rejected.media.reason, 'MESSAGE_COMBINATION_UNSUPPORTED');
    }
    assert.equal(records.length, beforeInspect);
  }
  const corrupt = Media.image({ data: Buffer.from('not an image').toString('base64') });
  const [invalidFormat] = await run(e =>
    useMessage(e)[0].send({ format: Format.create().addMarkdown(Format.createMarkdown().addImage(corrupt)), strategy: 'fallback' })
  );
  assert.equal(invalidFormat.media.reason, 'MEDIA_FORMAT_UNSUPPORTED');
  assert.equal(records.length, beforeInspect);

  const preview = await run(e => useMessage(e)[0].inspect(bubble));
  assert.equal(preview.supported, true);
  assert.equal(preview.plan.actual, 'markdown');
  assert.equal(preview.estimated.quotaCost, 0);
  const strict = await run(e => useMessage(e)[0].send({ format: bubble, strategy: 'strict' }));
  assert.equal(strict[0].media.reason, 'MEDIA_USAGE_UNSUPPORTED');
  const expired = { ...resource, expiration: { mode: 'fixed', expiresAt: Date.now() - 1 } };
  const stale = await run(e => useMessage(e)[0].send(Format.create().addImage(expired).value));
  assert.equal(stale[0].media.reason, 'MEDIA_EXPIRED');
  const conflict = await run(e => useMessage(e)[0].send(Format.create().addImage(resource).addImage('https://example.org/extra.png').value));
  assert.equal(conflict[0].media.reason, 'MESSAGE_COMBINATION_UNSUPPORTED');
  assert.equal(records.length, beforeInspect);
  const promoted = await run(e => useMessage(e)[0].send(bubble.value));
  assert.equal(promoted[0].code, ResultCode.Ok);
  assert.deepEqual(promoted[0].delivery, { requested: 'message', actual: 'markdown', converted: true, degraded: false, uploaded: false, reused: true });
  assert.equal(records.length, beforeInspect + 1);
  assert.equal(records.at(-1).body.msg_type, 2);
  assert(records.at(-1).body.markdown.content.includes(resource.reference));
  assert(records.at(-1).body.markdown.content.startsWith('菜单'));
  assert.deepEqual(bubble.value, original);
  const external = format(Media.image({ url: 'https://example.org/public.png' }));
  const externalResult = await run(e => useMessage(e)[0].send(external));
  assert.equal(externalResult[0].code, ResultCode.Ok);
  assert.equal(records.length, beforeInspect + 2);
  assert(records.at(-1).body.markdown.content.includes('https://example.org/public.png'));
  assert.equal(records.at(-1).body.markdown.force_verify_image_resource, true);
  assert.equal(external[0].value[0].value[1].media.kind, 'media-source');
  const quota = await run(e => useMedia(e)[0].quota({ usage: 'markdown' }));
  assert.equal(quota.data.used, images.size);
  assert.equal(quota.data.remaining, 100 - images.size);
  const local = Media.image({ filePath: path, name: 'fresh.png' });
  const localMessage = Format.create().addMarkdown(Format.createMarkdown().addText('说明').addImage(local));
  const start = records.length;
  const estimate = await run(e => useMessage(e)[0].inspect(localMessage));
  assert.equal(estimate.estimated.quotaCost, 1);
  assert.equal(records.length, start);
  const statsBefore = (await run(e => useMedia(e)[0].gcStats())).data;
  assert.equal(records.length, start);
  mode = 'quota';
  const full = await run(e => useMessage(e)[0].send(localMessage.value));
  assert.equal(full[0].media.reason, 'MEDIA_QUOTA_EXCEEDED');
  assert.equal(full[0].media.failure.data.code, 40035007);
  assert.deepEqual(
    records.slice(start).map(r => r.path),
    ['/v2/media-images/prepare', '/v2/media-images']
  );
  const degraded = await run(e => useMessage(e)[0].send({ format: localMessage, strategy: 'fallback' }));
  assert.equal(degraded[0].code, ResultCode.Ok);
  assert.equal(degraded[0].delivery.degraded, true);
  const requestCount = records.length;
  const statsAfter = (await run(e => useMedia(e)[0].gcStats())).data;
  assert.equal(records.length, requestCount, 'stats must not call QQ');
  assert.equal(statsAfter.delivery.attempts - statsBefore.delivery.attempts, 2);
  assert.equal(statsAfter.delivery.failed - statsBefore.delivery.failed, 1);
  assert.equal(statsAfter.delivery.degraded - statsBefore.delivery.degraded, 1);
  assert(statsAfter.platformQuotaErrors > statsBefore.platformQuotaErrors);
  assert.equal(statsAfter.activeScopes, 0);
  assert(!JSON.stringify(statsAfter).includes('qqbot-media://'));
  assert.equal(degraded[0].delivery.actual, 'message');
  assert.equal(records.at(-1).body.msg_type, 7);
  assert.equal(records.at(-1).body.content, '说明');
  assert.equal(records.slice(start).filter(x => x.path.endsWith('/messages')).length, 1);
  mode = 'send-fail';
  const sentCount = records.length;
  const rejected = await run(e => useMessage(e)[0].send({ format: bubble, strategy: 'fallback' }));
  assert.equal(rejected[0].media.stage, 'send');
  assert.equal(records.length, sentCount + 1);
  mode = 'expired';
  const invalid = await run(e => useMessage(e)[0].send(bubble.value));
  assert.equal(invalid[0].media.reason, 'MEDIA_EXPIRED');
  assert.equal(invalid[0].media.failure.code, 40035009);
  const afterExpiry = records.length;
  const [staleHit] = await run(e => useMessage(e)[0].send(bubble.value));
  assert.equal(staleHit.media.stage, 'prepare');
  assert.equal(staleHit.media.reason, 'MEDIA_EXPIRED');
  assert.equal(records.length, afterExpiry, 'known expired references never reach dispatch');
  mode = '';
  prepared = records.filter(row => row.path.endsWith('/prepare')).length;
  const managed = await app.runHandler(async () => {
    const [media] = useMedia({ Platform: 'qq-bot', BotId: 'app' });
    assert.equal((await media.capabilities()).data.usages.markdown.maxItems, 100);
    assert.equal((await media.gcPolicy({ usage: 'message' })).remote, 'off');
    assert.equal((await media.gcPolicy({ usage: 'markdown' })).remote, 'pressure');
    assert.equal((await media.list({ usage: 'markdown', cursor: 'next' })).data.Items[0].id, resource.id);
    assert.equal((await media.delete(resource)).media.reason, 'MEDIA_BUSY');
    assert(images.has(resource.id));
    const clock = Date.now;
    try {
      Date.now = () => clock() + 601000;
      assert.equal((await media.delete(resource)).code, ResultCode.Ok);
    } finally {
      Date.now = clock;
    }
  }, event());
  assert(!managed.errors.length);
  assert(records.some(row => row.cursor === 'next'));
  assert.equal(images.size, 0);
  await app.runHandler(async e => useMessage(e)[0].send(format(Media.image({ filePath: path }))), event());
  assert.equal(records.filter(row => row.path.endsWith('/prepare')).length, prepared + 1, 'Deleting invalidates local reuse');
  const source = format(Media.image({ filePath: path }));
  const lastUpload = count;
  mode = 'expired';
  const [expiredHit] = await run(e => useMessage(e)[0].send(source));
  assert.equal(expiredHit.delivery.uploaded, true);
  assert.equal(expiredHit.media.reason, 'MEDIA_EXPIRED');
  assert.equal(count, lastUpload + 1, 'only one retry on a definitive expired rejection');
  mode = '';
  const [fresh] = await run(e => useMessage(e)[0].send(source));
  assert.equal(fresh.delivery.uploaded, true);
  assert.equal(count, lastUpload + 2);
  const originalSource = structuredClone(source);
  const startRetry = records.length;
  mode = 'transfer-once';
  const [fixed] = await run(e => useMessage(e)[0].send(source));
  assert.equal(fixed.code, ResultCode.Ok);
  const retried = records.slice(startRetry).filter(row => row.path.endsWith('/messages'));
  assert.equal(retried.length, 2);
  assert(retried.every(row => row.body.markdown.force_verify_image_resource === true));
  assert.notEqual(retried[0].body.markdown.content, retried[1].body.markdown.content);
  assert.deepEqual(source, originalSource);
  const counts = (await run(e => useMedia(e)[0].gcStats())).data;
  assert.equal(counts.delivery.imageTransferRecovered, 1);
  assert(counts.postSendProtected > 0);
  mode = 'receipt-expired';
  const checkId = records.length;
  await run(e => useMessage(e)[0].send(source));
  assert.equal(records.slice(checkId).filter(row => row.path.endsWith('/messages')).length, 1);
  mode = '';
  mode = 'expired-once';
  const [restored] = await run(e => useMessage(e)[0].send(source));
  assert.equal(restored.code, ResultCode.Ok);
  assert.equal((await run(e => useMedia(e)[0].gcStats())).data.delivery.expiredResourceRecovered, 1);
  mode = 'ambiguous-transfer';
  const callsBefore = records.length;
  const [ambiguousResult] = await run(e => useMessage(e)[0].send(source));
  assert.equal(ambiguousResult.code, ResultCode.Fail);
  assert.equal(records.slice(callsBefore).filter(r => r.path.endsWith('/messages')).length, 1);
  mode = '';
  const originalClock = Date.now;
  try {
    const t = originalClock();
    Date.now = () => t + 601000;
    images.delete(resource.id);
    const start = records.length;
    const [old] = await run(e => useMessage(e)[0].send(bubble.value));
    assert.equal(old.media.reason, 'MEDIA_EXPIRED');
    assert(!records.slice(start).some(row => row.path.endsWith('/messages')));
  } finally {
    Date.now = originalClock;
  }

  const before = records.length;
  const foreign = await app.runHandler(async e => useMessage(e)[0].send(format({ ...resource, owner: { platform: 'qq-bot', botId: 'other' } })), event());
  assert.equal(foreign.value[0].media.stage, 'prepare');
  assert.equal(records.length, before);
  const native = await app.runHandler(async e => {
    const uploaded = await useMedia(e)[0].upload({ type: 'image', filePath: path, usage: 'message' });
    return useMessage(e)[0].send(Format.create().addImage(uploaded.data).value);
  }, event());
  assert.equal(native.value[0].code, ResultCode.Ok);
  assert(records.some(row => row.path.endsWith('/messages') && row.body.media?.file_info === 'native-file'));
  const materials = new QQImageMaterials(client, 'app', directory);
  await materials.upload({ url: `${origin}/source.png`, name: 'url.png' });
  await assert.rejects(materials.upload({ data: Buffer.from('not an image').toString('base64') }), /support/);
  await assert.rejects(materials.upload({ data: png.toString('base64'), name: 'wrong.jpg' }), /extension/);
  for (const failure of ['bad-etag', 'put-fail', 'complete-fail', 'quota']) {
    mode = failure;
    await assert.rejects(materials.upload({ data: png.toString('base64'), name: `${failure}.png` }));
  }
  mode = '';
  const previous = count;
  const concurrent = await Promise.all([
    materials.upload({ data: png.toString('base64'), name: 'concurrent.png' }),
    materials.upload({ data: png.toString('base64'), name: 'concurrent.png' })
  ]);
  assert.equal(concurrent[0].id, concurrent[1].id);
  assert.equal(count, previous + 1);
  const keys = () => Format.createButtonGroup().addButton('查询', '/query');
  const file = 'base64://' + png.toString('base64');
  const url = origin + '/source.png';
  const parts = {
    text: Format.create().addText('正文'),
    link: Format.create().addLink('链接', { link: 'https://example.org' }),
    mention: Format.create().addMention('other'),
    image: Format.create().addImage(png),
    imageFile: Format.create().addImageFile(path),
    imageURL: Format.create().addImageURL(url),
    audio: Format.create().addAudio(file),
    video: Format.create().addVideo(file),
    attachment: Format.create().addAttachment(file),
    markdown: Format.create().addMarkdown(Format.createMarkdown().addBold('加粗')),
    raw: Format.create().addMarkdownOriginal('原文'),
    buttons: Format.create().addButtonGroup(keys()),
    select: Format.create().addSelect([{ label: '选项', value: 'item' }]),
    embed: Format.create().addEmbed({ title: '卡片', fields: [{ name: '字段', value: '内容' }] })
  };
  const markers = { text: '正文', link: '链接', mention: 'other', markdown: '加粗', raw: '原文', select: '选项', embed: '内容' };
  const matrix = async markdownOnly => {
    let sent = 0,
      blocked = 0;
    for (const scope of ['group', 'c2c']) {
      const target = scope === 'group' ? event() : app.events.privateMessage({ platform: 'qq-bot', botId: 'app', userId: 'u' });
      const result = await app.runHandler(async e => {
        const [message] = useMessage(e);
        for (const a of Object.keys(parts))
          for (const b of Object.keys(parts)) {
            const pair = [a, b];
            const label = [scope, markdownOnly, a, b].join('/');
            const format = pair.flatMap(k => parts[k].value);
            const original = structuredClone(format);
            const files = pair.filter(k => ['image', 'imageURL', 'imageFile', 'audio', 'video', 'attachment'].includes(k));
            const hasMd = pair.some(k => ['markdown', 'raw'].includes(k));
            const buttons = pair.filter(k => k === 'buttons').length;
            const labels = buttons && files.some(k => !k.startsWith('image'));
            const requireMd = hasMd || (buttons > 0 && !labels);
            const invalid = files.length > 1 || (requireMd && files.some(k => !k.startsWith('image')));
            const offset = records.length;
            const check = await message.inspect(format);
            assert.equal(check.supported, !invalid, label);
            assert.equal(records.length, offset, label);
            const [receipt] = await message.send(format);
            assert.deepEqual(format, original, label);
            if (invalid) {
              assert.equal(receipt?.media?.reason, 'MESSAGE_COMBINATION_UNSUPPORTED', label);
              assert.equal(records.length, offset, label);
              blocked++;
              continue;
            }
            assert.equal(receipt?.code, ResultCode.Ok, label);
            const messages = records.slice(offset).filter(r => r.path.endsWith('/messages'));
            assert.equal(messages.length, 1, label);
            assert.equal(messages[0].path, scope === 'group' ? '/v2/groups/g/messages' : '/v2/users/u/messages', label);
            const body = messages[0].body;
            assert.equal(body.msg_type, requireMd || buttons === 2 ? 2 : files.length ? 7 : 0, label);
            assert.equal(body.keyboard?.content.rows.length ?? 0, labels ? 0 : buttons, label);
            if (labels) {
              assert.equal(receipt.delivery.degraded, true, label);
              assert.match(body.content, /查询.*\/query/, label);
            }
            if (buttons && requireMd) assert(!records.slice(offset).some(r => r.path.endsWith('/files')), label);
            const text = body.markdown?.content ?? body.content ?? '';
            for (const k of pair) if (markers[k]) assert(text.includes(markers[k]), label);
            if (files.length && requireMd) assert(text.includes('![text'), label);
            if (files.length && !requireMd) assert.equal(body.media.file_info, 'native-file', label);
            if (scope === 'c2c') assert(!text.includes('qqbot-at-user'), label);
            sent++;
          }
      }, target);
      if (result.errors.length) throw result.errors[0];
    }
    assert.equal(sent + blocked, 392);
    console.log('QQ combination matrix', markdownOnly ? 'restricted' : 'cold', { sent, blocked });
  };
  await matrix(false);
  mode = 'quota';
  const withKeys = Format.create()
    .addMarkdown(Format.createMarkdown().addImage(Media.image({ filePath: path, name: 'no-space.png' })))
    .addButtonGroup(keys());
  const [fallback] = await run(e => useMessage(e)[0].send({ format: withKeys, strategy: 'fallback' }));
  assert.equal(fallback.code, ResultCode.Ok);
  assert.equal(fallback.delivery.degraded, true);
  assert.equal(records.at(-2).body.msg_type, 7);
  assert.equal(records.at(-2).body.keyboard, undefined);
  assert.equal(records.at(-1).body.msg_type, 2);
  assert.equal(records.at(-1).body.keyboard.content.rows[0].buttons[0].action.data, '/query');
  mode = '';
  const legacyGroup = { ...parts.buttons.value[0], type: 'ButtonGroup' };
  const overflow = Array(6).fill(legacyGroup);
  const tooWide = [{ ...legacyGroup, value: [{ type: 'ButtonRow', value: Array(6).fill(legacyGroup.value[0].value[0]) }] }];
  for (const bad of [overflow, tooWide]) {
    const start = records.length;
    const [receipt] = await run(e => useMessage(e)[0].send(bad));
    assert.equal(receipt.media.reason, 'MESSAGE_COMBINATION_UNSUPPORTED');
    assert.equal(records.length, start);
  }
  await run(e => useMessage(e)[0].send([...parts.text.value, legacyGroup]));
  assert.equal(records.at(-1).body.keyboard.content.rows[0].buttons[0].action.data, '/query');
  const scopeEvent = scope => (scope === 'group' ? event() : app.events.privateMessage({ platform: 'qq-bot', botId: 'app', userId: 'u' }));
  const submit = async (scope, format, opts = {}) => {
    const result = await app.runHandler(e => useMessage(e)[0].send({ format, ...opts }), scopeEvent(scope));
    assert.deepEqual(result.errors, []);
    return result.value[0];
  };
  const attempts = start =>
    records
      .slice(start)
      .filter(row => row.path.endsWith('/messages'))
      .map(row => row.body);
  const imageKeys = Format.create().addText('菜单').addImage(png).addButtonGroup(keys());
  // The mock accepts native requests too. A 200 response alone does not prove the keyboard was rendered.
  for (const scope of ['group', 'c2c']) {
    for (const format of [Format.create().addText('菜单').addButtonGroup(keys()), Format.create().addImage(png).addButtonGroup(keys()), imageKeys]) {
      const before = records.length;
      const sent = await submit(scope, format);
      assert.equal(sent.code, ResultCode.Ok);
      const requests = attempts(before);
      assert.equal(requests.length, 1);
      const [body] = requests;
      assert.equal(body.msg_type, 2);
      assert.equal(body.keyboard.content.rows[0].buttons[0].action.data, '/query');
      if (format.value.some(i => i.type === 'Image')) {
        assert.match(body.markdown.content, /qqbot-media/);
        assert.equal(body.markdown.force_verify_image_resource, true);
      }
      if (format.value.some(i => i.type === 'Text')) assert.match(body.markdown.content, /菜单/);
    }
  }
  for (const uncertain of ['ambiguous', 'denied', 'unavailable', 'server-code', 'disconnect', 'timeout', 'accepted-id']) {
    mode = uncertain;
    const start = records.length;
    const failed = await submit('group', imageKeys);
    assert.equal(failed.code, ResultCode.Fail, uncertain);
    assert.equal(attempts(start).length, 1, uncertain);
    assert.equal(attempts(start)[0].msg_type, 2, uncertain);
  }
  mode = 'restrict';
  const initial = records.length;
  const recovered = await submit('group', imageKeys, { replyId: 'original' });
  assert.equal(recovered.code, ResultCode.Ok);
  assert.equal(recovered.delivery.converted, true);
  const pair = attempts(initial);
  assert.deepEqual(
    pair.map(b => b.msg_type),
    [2]
  );
  assert.equal(pair[0].msg_id, 'original');
  assert.equal(pair[0].keyboard.content.rows[0].buttons[0].action.data, '/query');
  assert.match(pair[0].markdown.content, /菜单.*qqbot-media/s);
  assert.match(pair[0].markdown.content, /#1px #1px/);
  const predicted = await run(e => useMessage(e)[0].inspect(imageKeys));
  assert.equal(predicted.plan.actual, 'markdown');
  assert.equal(predicted.estimated.quotaCost, 1);
  const cold = records.length;
  const textKeys = Format.create().addText('文字').addButtonGroup(keys());
  const denied = await submit('group', textKeys, { strategy: 'strict' });
  assert.equal(denied.media.reason, 'MESSAGE_COMBINATION_UNSUPPORTED');
  assert.equal(records.length, cold, 'strict rejects before transport');
  mode = 'reject-both';
  const twice = records.length;
  const failedAgain = await submit('c2c', textKeys);
  assert.equal(failedAgain.code, ResultCode.Fail);
  assert.deepEqual(
    attempts(twice).map(b => b.msg_type),
    [2]
  );
  mode = 'restrict';
  const proactive = records.length;
  const [directRetry] = await run(() =>
    MessageDirect.create().sendToUser({ OpenID: 'C2C:u', BotId: 'app', format: Format.create().addImage(url).addButtonGroup(keys()) })
  );
  assert.equal(directRetry.code, ResultCode.Ok);
  assert(records.at(-1).body.markdown.content.includes(url));
  assert(!records.slice(proactive).some(row => row.path.endsWith('/prepare')));
  assert.deepEqual(
    attempts(proactive).map(b => b.msg_type),
    [2]
  );
  for (const scope of ['group', 'c2c'])
    for (const kind of ['audio', 'video', 'attachment']) {
      const before = records.length;
      const input = [...parts[kind].value, ...parts.buttons.value];
      const blocked = await submit(scope, input, { strategy: 'strict' });
      assert.equal(blocked.media.reason, 'MESSAGE_COMBINATION_UNSUPPORTED');
      assert.equal(records.length, before);
      const sent = await submit(scope, input);
      assert.equal(sent.delivery.degraded, true);
      assert.deepEqual(
        attempts(before).map(b => b.msg_type),
        [7]
      );
      assert.match(attempts(before)[0].content, /查询.*\/query/);
      assert.equal(attempts(before)[0].keyboard, undefined);
    }
  mode = '';
  const linked = Format.create().addImage(url).addButtonGroup(keys());
  const offset = records.length;
  const [strictPair] = await run(e => useMessage(e)[0].send({ format: linked, strategy: 'strict' }));
  assert.equal(strictPair.media.reason, 'MESSAGE_COMBINATION_UNSUPPORTED');
  assert.equal(records.length, offset);
  const [converted] = await run(e => useMessage(e)[0].send(linked.value));
  assert.equal(converted.delivery.converted, true);
  assert.equal(records.length, offset + 1);
  assert(records.at(-1).body.markdown.content.includes(url));
  assert.equal(records.at(-1).body.keyboard.content.rows[0].buttons[0].action.data, '/query');
  const direct = MessageDirect.create();
  for (const send of [
    () => direct.sendToTarget({ target: { scope: 'group', targetId: 'g', BotId: 'app' }, format: linked }),
    () => direct.sendToChannel({ SpaceId: 'GROUP:g', BotId: 'app', format: linked.value }),
    () => direct.sendToUser({ OpenID: 'C2C:u', BotId: 'app', format: linked })
  ]) {
    const before = records.length;
    const [result] = await run(send);
    assert.equal(result.code, ResultCode.Ok);
    assert.equal(records.length, before + 1);
    assert(records.at(-1).body.markdown.content.includes(url));
    assert.equal(records.at(-1).body.keyboard.content.rows[0].buttons[0].action.data, '/query');
  }
  const opaque = await run(e => useMedia(e)[0].upload({ type: 'image', filePath: path, usage: 'message' }));
  const noSource = Format.create().addImage(opaque.data).addButtonGroup(keys());
  const beforeToken = records.length;
  const [unusable] = await run(e => useMessage(e)[0].send({ format: noSource, strategy: 'fallback' }));
  assert.equal(unusable.media.reason, 'MESSAGE_COMBINATION_UNSUPPORTED');
  assert.equal(records.length, beforeToken);
  mode = 'quota';
  const [noSpace] = await run(e => useMessage(e)[0].send({ format: withKeys, strategy: 'fallback' }));
  assert.equal(noSpace.code, ResultCode.Ok);
  assert.equal(noSpace.delivery.degraded, true);
  assert.equal(records[beforeToken].path, '/v2/media-images/prepare');
  assert.equal(records.slice(beforeToken).filter(r => r.path === '/v2/groups/g/files').length, 1);
  const quotaMessages = attempts(beforeToken);
  assert.deepEqual(
    quotaMessages.map(b => b.msg_type),
    [7, 2]
  );
  assert.equal(quotaMessages[0].media.file_info, 'native-file');
  assert.equal(quotaMessages[1].keyboard.content.rows[0].buttons[0].action.data, '/query');
  const autoStart = records.length;
  const auto = Format.create()
    .addImage(Media.image({ filePath: path, name: 'no-space.png' }))
    .addText('登录说明\n第二行')
    .addButtonGroup(keys());
  const [quotaAuto] = await run(e => useMessage(e)[0].send({ format: auto }));
  assert.equal(quotaAuto.code, ResultCode.Ok);
  assert.equal(quotaAuto.delivery.degraded, true);
  const separated = attempts(autoStart);
  assert.deepEqual(
    separated.map(b => b.msg_type),
    [7, 2]
  );
  assert.equal(separated[0].content, '登录说明\n第二行');
  assert.equal(separated[1].keyboard.content.rows[0].buttons[0].action.data, '/query');
  mode = 'quota-controls';
  const rejectedStart = records.length;
  const receipts = await run(e => useMessage(e)[0].send({ format: auto }));
  assert.deepEqual(
    receipts.map(r => r.code),
    [ResultCode.Ok, ResultCode.Fail]
  );
  assert.deepEqual(
    attempts(rejectedStart).map(r => r.msg_type),
    [7, 2]
  );
  mode = 'restrict';
  await matrix(true);
  mode = '';
  mode = 'no-md-buttons';
  const denial = records.length;
  assert.equal((await submit('group', linked)).media.reason, 'MESSAGE_COMBINATION_UNSUPPORTED');
  assert.equal(records.length, denial + 1);
  mode = '';
  const learned = records.length;
  assert.equal((await submit('group', imageKeys)).media.stage, 'prepare');
  assert.equal(records.length, learned);
  assert.equal((await submit('c2c', linked)).code, ResultCode.Ok);
  const realClock = Date.now;
  try {
    Date.now = () => realClock() + 31 * 60 * 1000;
    assert.equal((await submit('group', linked)).code, ResultCode.Ok);
  } finally {
    Date.now = realClock;
  }
  app.configure({ 'qq-bot': { app_id: 'app', markdownToText: true } });
  const plain = Format.create().addImage(png).addButtonGroup(keys());
  const [plainReceipt] = await run(e => useMessage(e)[0].send(plain.value));
  assert.equal(plainReceipt.delivery.degraded, true);
  assert.equal(records.at(-1).body.msg_type, 7);
  assert.equal(records.at(-1).body.keyboard, undefined);
  assert.match(records.at(-1).body.content, /查询/);
  const beforeStrict = records.length;
  for (const format of [plain, parts.select, parts.embed, parts.markdown]) {
    const [denied] = await run(e => useMessage(e)[0].send({ format, strategy: 'strict' }));
    assert.equal(denied.media.reason, 'MESSAGE_COMBINATION_UNSUPPORTED');
  }
  assert.equal(records.length, beforeStrict);
  console.log(
    'Verified real HTTP Markdown materials, MIME/hash/ETag, token isolation, nested delivery, resource retry, cache/delete, quota failures and native image resources.'
  );
} finally {
  await app.dispose();
  await new Promise(resolve => server.close(resolve));
  rmSync(directory, { recursive: true, force: true });
  await shutdownLogger();
}

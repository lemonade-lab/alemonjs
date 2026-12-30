import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import axios from 'axios';
import { Format, Media, ResultCode, useMedia, useMessage, shutdownLogger } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
import { register } from '../lib/register.js';
import { QQBotAPI } from '../lib/sdk/api.js';
import { createAxiosInstance } from '../lib/sdk/instance.js';

const dir = mkdtempSync(join(tmpdir(), 'qq-gc-'));
const live = new Map(),
  uploads = new Map(),
  removed = [],
  messages = [];
const md5 = data => createHash('md5').update(data).digest('hex');
let origin,
  id = 0,
  full = 0,
  reads = 0,
  race = false,
  wireInteger = Number,
  brokenPage = false,
  failDelete = false;
let blocked;
const s3Uploads = [],
  externalMessages = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url, origin);
  const path = url.pathname;
  const chunks = [];
  for await (const data of req) chunks.push(data);
  const bytes = Buffer.concat(chunks);
  const json = (data, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
    res.end(JSON.stringify(data));
  };
  if (req.method === 'PUT' && path.startsWith('/images/alemonjs/temp/')) {
    s3Uploads.push({ path, bytes });
    return json({});
  }
  if (req.method === 'PUT') {
    assert.equal(req.headers.authorization, undefined);
    const hash = md5(bytes);
    assert.equal(uploads.get(path.slice(1)), hash);
    res.writeHead(200, { etag: hash });
    res.end();
    return;
  }
  const body = bytes.length ? JSON.parse(bytes.toString()) : {};
  if (path === '/v2/media-images/prepare') {
    if (race) {
      while (live.size < 99) {
        const key = 'outside-' + live.size;
        live.set(key, { image_id: key, url: 'qqbot-media://image/v1/' + key, ttl: 7776000 });
      }
      live.set('external', { image_id: 'external', url: 'qqbot-media://image/v1/external', ttl: 7776000 });
      race = false;
    }
    if (live.size >= 100) {
      full++;
      return json({ code: 40035007, message: 'quota full' }, 400);
    }
    const token = String(++id);
    uploads.set(token, body.md5);
    return json({ upload_id: token, presigned_url: origin + '/' + token });
  }
  if (path === '/v2/media-images/complete') {
    assert.equal(uploads.get(body.upload_id), body.md5);
    const item = { image_id: body.upload_id, url: 'qqbot-media://image/v1/' + body.upload_id, ttl: 7776000 };
    live.set(item.image_id, item);
    assert(live.size <= 100);
    return json(item);
  }
  if (path === '/v2/media-images') {
    reads++;
    const start = Number(url.searchParams.get('cursor') ?? 0);
    return json({
      images: [...live.values()].slice(start, start + 40),
      total: wireInteger(live.size + (brokenPage && start === 40 ? 1 : 0)),
      next_cursor: start + 40 < live.size ? String(start + 40) : ''
    });
  }
  if (req.method === 'DELETE') {
    if (failDelete) return json({ code: 999, message: 'busy' }, 503);
    const key = path.split('/')[3];
    assert(live.has(key));
    live.delete(key);
    removed.push(key);
    return json({});
  }
  if (path === '/v2/groups/g/messages') {
    if (body.markdown.content.includes('https://cdn.example.com/')) {
      externalMessages.push(body);
      return json({ id: 'external' });
    }
    const ref = body.markdown.content.match(/qqbot-media:\/\/image\/v1\/(\d+)/)[1];
    if (!messages.length) {
      assert.equal(body.msg_type, 2);
      assert.equal(body.keyboard.content.rows[0].buttons[0].action.data, '/menu');
    }
    messages.push(ref);
    if (blocked && ref === blocked.id) {
      blocked.started.resolve();
      await blocked.resume.promise;
    }
    assert(live.has(ref), 'a referenced image was removed during send');
    return json({ id: String(messages.length) });
  }
  json({ error: path }, 404);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
origin = 'http://127.0.0.1:' + server.address().port;
const http = axios.create({ baseURL: origin, proxy: false, timeout: 5000 });
const app = createTestApp({ config: { 'qq-bot': { app_id: 'app' } } });
const event = () => app.events.groupMessage({ platform: 'qq-bot', botId: 'app', groupId: 'g' });
async function start(mediaDirectory = dir) {
  const client = new QQBotAPI({ app_id: 'app' });
  client.on = () => client;
  client.groupService = opts => createAxiosInstance(http, opts);
  const { value: adapter } = await app.runHandler(
    () => register(client, { botId: 'app', mediaDirectory, cbp: { send() {}, onactions() {}, onapis() {} } }),
    event()
  );
  for (const action of [
    'media.resource.delete',
    'media.resource.stats',
    'media.resource.releaseScope',
    'media.resource.renewScope',
    'media.resource.upload',
    'media.resource.resolve',
    'media.resource.capabilities',
    'message.send'
  ]) {
    app.actions.on(action, req => new Promise((resolve, reject) => adapter.onAction(req, resolve).catch(reject)));
  }
}
const real = Date.now;
let now = real();
Date.now = () => now;
try {
  const { createCanvas } = createRequire(import.meta.resolve('alemonjs'))('@napi-rs/canvas');
  const data = [];
  const canvas = createCanvas(2, 2),
    ctx = canvas.getContext('2d');
  for (let i = 0; i < 105; i++) {
    ctx.fillStyle = 'rgb(' + i + ',64,128)';
    ctx.fillRect(0, 0, 2, 2);
    data.push(canvas.toBuffer('image/png').toString('base64'));
  }
  const format = i => Format.create().addMarkdown(Format.createMarkdown().addBlockquote(Format.createMarkdown().addImage(Media.image({ data: data[i] }))));
  const run = async fn => {
    const result = await app.runHandler(async e => fn(useMessage(e)[0], useMedia(e)[0]), event());
    if (result.errors.length) throw result.errors[0];
    return result.value;
  };
  let inFlightResource;
  await start();
  await run(async (message, media) => {
    const saved = await media.upload({ type: 'image', usage: 'markdown', data: data[0] });
    assert.equal(saved.data.id, '1');
    assert.equal(saved.data.lifecycle.scope, 'event');
    const busyManual = await media.delete(saved.data);
    assert.equal(busyManual.media.reason, 'MEDIA_BUSY');
    assert(live.has('1'));
    for (let i = 1; i < 90; i++) {
      const input =
        i === 1
          ? Format.create()
              .addMarkdown(Format.createMarkdown().addImage(Media.image({ data: data[i] })))
              .addButtonGroup(Format.createButtonGroup().addButton('菜单', '/menu'))
          : format(i);
      const [r] = await message.send({ format: input, strategy: 'strict' });
      assert.equal(r.code, ResultCode.Ok);
      assert.equal(r.media.resources[0].lifecycle.scope, 'operation');
      if (i === 2) inFlightResource = r.media.resources[0];
    }
    assert.equal(live.size, 90);
    assert.equal(messages.length, 89);
    assert.equal(reads, 4, 'startup and a final paginated check before slot 90');
    assert.equal(removed.length, 0);
    const [busy] = await message.send(format(100).value);
    assert.equal(full, 0, 'no 91st native upload');
    assert.equal(id, 90);
    assert.equal(busy.media.reason, 'MEDIA_QUOTA_EXCEEDED');
    const beforeStats = reads;
    const { data: stats } = await media.gcStats();
    assert.equal(stats.capacity, 90);
    assert.equal(stats.uploads, 90);
    assert.equal(stats.activeScopes, 1);
    assert.equal(stats.activeReferences, 1);
    assert.equal(stats.capacityRejected, 1);
    assert.equal(stats.platformQuotaErrors, 0);
    assert.equal(reads, beforeStats);
    assert.equal(removed.length, 0, 'fresh or manual material is never disposable');
    assert.equal(messages.length, 89);
  });
  now += 60000;
  await start();
  await run(async (message, media) => {
    const [hit] = await message.send(format(89).value);
    assert.equal(hit.delivery.reused, true);
    assert.equal(id, 90);
    const promoted = await media.upload({ type: 'image', usage: 'markdown', data: data[1] });
    assert.equal(promoted.data.id, '2');
    blocked = { id: '3', started: Promise.withResolvers(), resume: Promise.withResolvers() };
    const active = message.send(format(2).value);
    await blocked.started.promise;
    try {
      assert.equal((await media.gcStats()).data.activeScopes, 2);
      const busySend = await media.delete(inFlightResource);
      assert.equal(busySend.media.reason, 'MEDIA_BUSY');
      assert(live.has('3'));
      assert.equal(removed.length, 0);
      now += 60000;
      const [ok] = await message.send(format(100).value);
      assert.equal(ok.code, ResultCode.Ok);
      assert.equal(id, 91);
      assert.equal(live.size, 81);
      assert.deepEqual(removed, ['1', ...Array.from({ length: 9 }, (_, i) => String(i + 4))]);
      assert.ok(reads >= 7, 'restart and pressure read paginated inventories');
      now += 60000;
      race = true;
      const before = messages.length;
      const [recovered] = await message.send(format(101).value);
      assert.equal(recovered.code, ResultCode.Ok);
      assert.equal(messages.length, before + 1);
      assert.equal(full, 1);
      assert.equal(live.size, 81);
      assert.equal(removed.length, 40);
      assert.equal(new Set(removed).size, removed.length);
      while (live.size < 100) {
        const key = 'fill-' + live.size;
        live.set(key, { image_id: key, url: 'qqbot-media://image/v1/' + key, ttl: 7776000 });
      }
      assert(live.has('external'));
      now += 60000;
      failDelete = true;
      const [failed] = await message.send(format(102).value);
      assert.equal(failed.media.reason, 'MEDIA_QUOTA_EXCEEDED');
      assert.equal(messages.length, before + 1);
      assert.equal((await message.send(format(101).value))[0].code, ResultCode.Ok);
      assert(!live.has('1') && live.has('2') && live.has('3') && live.has('external'));
    } finally {
      blocked.resume.resolve();
    }
    assert.equal((await active)[0].code, ResultCode.Ok);
  });
  // An upgrade or lost volume leaves all 100 images on QQ and no source hashes.
  blocked = undefined;
  failDelete = false;
  live.clear();
  removed.length = 0;
  // QQ serializes int64/uint64 as decimal strings on every inventory page.
  wireInteger = String;
  const seconds = Math.floor(now / 1000);
  for (let i = 100; i > 0; i--) {
    const key = 'app_' + i;
    live.set(key, {
      image_id: key,
      url: 'qqbot-media://image/v1/old' + i,
      created_at: String(seconds - 7200),
      expires_at: String(seconds + 7776000 - 3600 + i),
      preview_url: 'https://secret.invalid/temporary'
    });
  }
  const input = Format.create()
    .addMarkdown(Format.createMarkdown().addImage(Media.image({ data: data[104] })))
    .addButtonGroup(Format.createButtonGroup().addButton('菜单', '/menu'));
  const historical = join(dir, 'upgrade');
  app.configure({ 'qq-bot': { app_id: 'app', mediaGC: { takeoverHistory: false } } });
  await start(historical);
  const prior = messages.length;
  const before = reads;
  await run(async message => {
    assert.equal((await message.inspect(input)).supported, true);
    assert.equal(reads, before, 'preflight performs no remote requests');
    const [safe] = await message.send({ format: input, strategy: 'strict' });
    assert.equal(safe.media.reason, 'MEDIA_QUOTA_EXCEEDED');
    assert.ok(reads >= before + 3, 'safety decision uses the complete paginated inventory');
    assert.equal(removed.length, 0);
    assert.equal(messages.length, prior);
  });
  // Repeat the same full inventory with S3 configured. Native GC still gets first refusal.
  app.configure({
    'qq-bot': { app_id: 'app', mediaGC: { takeoverHistory: false } },
    media: { storage: { endpoint: origin, bucket: 'images', accessKeyId: 'test', secretAccessKey: 'secret', publicUrl: 'https://cdn.example.com' } }
  });
  await start(join(dir, 'external'));
  const quotaBefore = full;
  await run(async message => {
    const [sent] = await message.send({ format: input, strategy: 'strict' });
    assert.equal(sent.code, ResultCode.Ok);
    assert.equal(full, quotaBefore);
    assert.equal(removed.length, 0);
    assert.equal(s3Uploads.length, 1);
    assert.deepEqual(s3Uploads[0].bytes, Buffer.from(data[104], 'base64'));
    assert.equal(externalMessages.length, 1);
    assert.equal(externalMessages[0].msg_type, 2);
    assert.ok(externalMessages[0].markdown.content.includes('https://cdn.example.com' + s3Uploads[0].path.slice('/images'.length)));
    assert.equal(externalMessages[0].keyboard.content.rows[0].buttons[0].action.data, '/menu');
  });
  app.configure({ 'qq-bot': { app_id: 'app', mediaGC: { protectedIds: ['app_1'] } } });
  brokenPage = true;
  await start(join(dir, 'inconsistent-pages'));
  await run(async message => {
    const [failed] = await message.send({ format: input, strategy: 'strict' });
    assert.equal(failed.media.reason, 'MEDIA_QUOTA_EXCEEDED');
    assert.equal(removed.length, 0, 'never delete from an inconsistent snapshot');
  });
  brokenPage = false;
  const actualDir = join(dir, 'missing-index');
  await start(actualDir);
  const previousFull = full;
  await run(async message => {
    const [sent] = await message.send({ format: input, strategy: 'strict' });
    assert.equal(sent.code, ResultCode.Ok);
    assert.equal(full, previousFull, 'full inventory is handled before prepare');
    assert.equal(live.size, 81);
    assert.equal(messages.length, prior + 1);
    assert.deepEqual(
      removed,
      Array.from({ length: 20 }, (_, i) => 'app_' + (i + 2))
    );
    assert(live.has('app_1'));
  });
  const savedIndex = readFileSync(
    join(
      actualDir,
      readdirSync(actualDir).find(name => name.endsWith('.json'))
    ),
    'utf8'
  );
  assert(!savedIndex.includes('secret.invalid'));
  assert.equal(JSON.parse(savedIndex).entries.length, 81);
  // The same source must be uploaded again after an external purge, not reuse a stale reference.
  live.clear();
  await start(actualDir);
  const uploadsBefore = id;
  await run(async message => {
    assert.equal((await message.send({ format: input, strategy: 'strict' }))[0].code, ResultCode.Ok);
    assert.equal(id, uploadsBefore + 1);
    assert.equal(live.size, 1);
    assert.deepEqual(
      removed,
      Array.from({ length: 20 }, (_, i) => 'app_' + (i + 2))
    );
  });
  live.clear();
  const baseline = removed.length;
  for (let i = 0; i < 100; i++) {
    const key = i === 0 ? 'other_0' : 'app_' + i;
    const created_at = seconds - 8000;
    live.set(key, { image_id: key, url: 'qqbot-media://image/v1/' + key, ...(i % 2 ? { created_at } : { expires_at: seconds + 8000 }) });
  }
  await start(join(dir, 'partial-dates'));
  await run(async message => {
    const first = await message.send({ format: input, strategy: 'strict' });
    assert.equal(first[0].media.reason, 'MEDIA_QUOTA_EXCEEDED');
    assert.equal(removed.length, baseline);
    now += 600001;
    const second = await message.send({ format: input, strategy: 'strict' });
    assert.equal(second[0].code, ResultCode.Ok);
    assert.equal(removed.length, baseline + 20);
    assert(live.has('other_0') && live.has('app_1'));
  });
  console.log('Verified full remote inventory after upgrade with empty index, explicit opt-out, automatic batch takeover, protected ID and a single send.');
  console.log(
    'QQ HTTP GC verified: 90 usable slots, blocked 91st allocation, restart, paginated inventory, pinned sends, event-scoped manual uploads, quota race and delete failure.'
  );
} finally {
  Date.now = real;
  await app.dispose();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
  await shutdownLogger();
}

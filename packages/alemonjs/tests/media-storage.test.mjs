import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createTestApp } from 'alemonjs/testing';
import { Format, Media, MessageDirect, ResultCode, useMessage, getConfig, shutdownLogger } from 'alemonjs';
import { mediaStorage } from '../lib/application/media-storage.js';
import { logger } from '../lib/common/logger.js';

after(() => {
  getConfig().dispose();
  return shutdownLogger();
});
const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const bytes = Buffer.from(data, 'base64');
const markdown = (source = { data }) => Format.create().addMarkdown(Format.createMarkdown().addImage(Media.image(source)));
const ok = data => [{ code: ResultCode.Ok, message: 'ok', data }];
const resource = {
  kind: 'media-resource',
  type: 'image',
  id: 'a',
  reference: 'qqbot-media://image/v1/a',
  usage: 'markdown',
  owner: { platform: 'qq-bot', botId: 'bot' }
};

async function setup(t, { onPut, status = 200, md = {}, reason = 'MEDIA_QUOTA_EXCEEDED', platform = 'qq-bot', rules = {} } = {}) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ url: req.url, method: req.method, headers: req.headers, body: Buffer.concat(chunks) });
    await onPut?.(requests.length);
    res.writeHead(status);
    res.end(status === 200 ? '' : '<Error><Code>AccessDenied</Code><Message>private-error</Message></Error>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const storage = {
    endpoint: 'http://127.0.0.1:' + server.address().port + '/',
    bucket: 'test-images',
    accessKeyId: 'test-access',
    secretAccessKey: 'test-secret',
    region: 'us-east-1',
    publicUrl: 'https://cdn.example.org/prefix/'
  };
  const app = createTestApp({ config: { media: { storage } } });
  t.after(() => app.dispose());
  app.actions.on('media.resource.capabilities', () =>
    ok({ usages: { message: { available: true }, markdown: { available: true, externalUrl: true, upload: true, ...md } }, combinations: rules })
  );
  app.actions.on('media.resource.resolve', () =>
    reason ? [{ code: ResultCode.Fail, data: null, message: 'unavailable', media: { stage: 'prepare', resources: [], reason } }] : ok(resource)
  );
  const run = async fn => {
    const r = await app.runHandler(e => fn(useMessage(e)[0]), app.events.groupMessage({ platform, botId: 'bot', groupId: 'g' }));
    if (r.errors.length) throw r.errors[0];
    return r;
  };
  const send = (format = markdown(), strategy) => run(m => m.send({ format, strategy }));
  return { app, storage, requests, send, run };
}

test('quota rejection uses a signed S3 PUT and keeps Markdown plus controls in one send', async t => {
  const { requests, send } = await setup(t);
  const input = markdown().addButtonGroup(Format.createButtonGroup().addButton('菜单', '/menu'));
  const result = await send(input);
  assert.equal(requests.length, 1);
  const req = requests[0];
  assert.equal(req.method, 'PUT');
  assert.match(req.url, /^\/test-images\/alemonjs\/temp\/[a-f0-9-]{36}$/);
  assert.match(req.headers.authorization, /^AWS4-HMAC-SHA256 Credential=test-access\/\d+\/us-east-1\/s3\/aws4_request/);
  assert.equal(req.headers['content-type'], 'image/png');
  assert.deepEqual(req.body, bytes);
  assert.deepEqual(
    result.actions.map(a => a.name),
    ['media.resource.capabilities', 'media.resource.resolve', 'message.send']
  );
  const nodes = result.messages[0].nodes;
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].value[0].value, 'https://cdn.example.org/prefix' + req.url.slice('/test-images'.length));
  assert.equal(nodes[0].value[0].media, undefined);
  assert.equal(input.value[0].value[0].media.source.data, data);
});

test('native success, existing URLs and ordinary attachments bypass S3', async t => {
  const { requests, send } = await setup(t, { reason: null });
  assert.equal((await send()).messages[0].nodes[0].value[0].value, resource.reference);
  assert.equal((await send(markdown({ url: 'https://example.org/a.png' }))).messages[0].nodes[0].value[0].value, 'https://example.org/a.png');
  assert.equal((await send(Format.create().addImage(bytes))).messages.length, 1);
  assert.equal(requests.length, 0);
});

test('URL-only Markdown stages no I/O during inspect and handles local files on send', async t => {
  const { run, send, requests } = await setup(t, { md: { upload: false } });
  const dir = await mkdtemp(join(tmpdir(), 'media-s3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filePath = join(dir, 'private.png');
  const input = markdown({ filePath });
  const plan = (await run(m => m.inspect(input))).value;
  assert.equal(plan.estimated.uploads, 0);
  assert.equal(requests.length, 0);
  await writeFile(filePath, bytes);
  const result = await send(input);
  assert.equal(requests.length, 1);
  assert.deepEqual(
    result.actions.map(a => a.name),
    ['media.resource.capabilities', 'message.send']
  );
  assert.equal(requests[0].url.includes('private'), false);
});

test('HTTPS-only attachment and oversized inline image use storage without a native upload', async t => {
  const { requests, send } = await setup(t, { platform: 'teams' });
  const result = await send(Format.create().addImage(bytes));
  assert.match(result.messages[0].nodes[0].value, /^https:\/\/cdn\.example\.org\//);
  assert.equal(requests.length, 1);
  const second = await setup(t, { md: { maxBytes: 4 } });
  const oversized = await second.send();
  assert.equal(
    oversized.actions.some(a => a.name === 'media.resource.resolve'),
    false
  );
  assert.equal(second.requests.length, 1);
});

test('no externalization for unknown failures, missing permission, invalid configuration or non-images', async t => {
  for (const options of [{ reason: 'MESSAGE_CONVERSION_FAILED' }, { md: { externalUrl: false } }, { md: { available: false } }]) {
    const { send, requests } = await setup(t, options);
    await send();
    assert.equal(requests.length, 0);
  }
  const { app, send, requests, storage } = await setup(t);
  await send(markdown({ data: 'eA==' }));
  for (const config of [{}, { media: { storage: { ...storage, secretAccessKey: '' } } }]) {
    app.configure(config);
    await send();
  }
  assert.equal(requests.length, 0);
});

test('failed S3 upload preserves original quota failure under strict strategy without replay', async t => {
  const { send, requests } = await setup(t, { status: 403 });
  const result = await send(markdown(), 'strict');
  assert.equal(requests.length, 1);
  assert.equal(result.messages.length, 0);
  assert.equal(result.value[0].media.reason, 'MEDIA_QUOTA_EXCEEDED');
  assert.doesNotMatch(JSON.stringify(result.value), /private-error|test-secret|test-access/);
});

test('only development startup warns against relying on media hooks for persistent storage', async t => {
  const { app, run, send } = await setup(t, { reason: null });
  const previous = process.env.NODE_ENV;
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  });
  const warnings = [];
  t.mock.method(logger, 'warn', message => {
    if (String(message).startsWith('[Media]')) warnings.push(message);
  });
  process.env.NODE_ENV = 'production';
  await run(() => mediaStorage(true));
  assert.equal(warnings.length, 0);
  process.env.NODE_ENV = 'development';
  await run(() => mediaStorage(true));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /框架内部临时.*不保证.*链接.*useMedia.*Hook.*持久化存储桶/);
  await send();
  app.configure({});
  await run(() => mediaStorage(true));
  assert.equal(warnings.length, 1);
});

test('startup announces only configured storage and never logs credentials', async t => {
  const { app, run, storage } = await setup(t);
  const logs = [];
  for (const method of ['warn', 'info'])
    t.mock.method(logger, method, (...args) => {
      if (String(args[0]).startsWith('[Media]')) logs.push(JSON.stringify(args));
    });
  await run(() => mediaStorage(true));
  assert.match(logs.join(' '), /已开启.*test-images/);
  assert.match(logs.join(' '), /过期清理/);
  app.configure({ media: { storage: { ...storage, endpoint: 'https://test-access:test-secret@localhost' } } });
  await run(() => mediaStorage(true));
  assert.match(logs.at(-1), /配置无效/);
  assert.doesNotMatch(logs.join(' '), /test-access|test-secret/);
  const count = logs.length;
  app.configure({});
  await run(() => mediaStorage(true));
  assert.equal(logs.length, count);
});

test('concurrent quota and URL-only sends share one actual URL per scope, no completed cache', async t => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { send, requests, app, storage } = await setup(t, {
    onPut: () => {
      started.resolve();
      return gate.promise;
    }
  });
  const sends = Array.from({ length: 16 }, () => send());
  await started.promise;
  gate.resolve();
  const results = await Promise.all(sends);
  assert.equal(requests.length, 1);
  const url = 'https://cdn.example.org/prefix' + requests[0].url.slice('/test-images'.length);
  for (const result of results) {
    assert.equal(result.messages.length, 1);
    assert.equal(result.messages[0].nodes[0].value[0].value, url);
  }
  await send();
  assert.equal(requests.length, 2);
  assert.notEqual(requests[1].url, requests[0].url);
  app.actions.on('media.resource.capabilities', () => ok({ usages: { markdown: { available: true, externalUrl: true, upload: false } } }));
  const staged = await Promise.all(Array.from({ length: 8 }, () => send()));
  assert.equal(requests.length, 3);
  for (const result of staged)
    assert.equal(result.messages[0].nodes[0].value[0].value, 'https://cdn.example.org/prefix' + requests[2].url.slice('/test-images'.length));
  app.configure({ media: { storage: { ...storage, bucket: 'different' } } });
  await send();
  assert.match(requests[3].url, /^\/different\//);
});

test('S3 queue limits simultaneous transfers and releases slots after overflow', async t => {
  const gate = Promise.withResolvers();
  const started = Promise.withResolvers();
  let active = 0,
    peak = 0;
  const { send, requests } = await setup(t, {
    onPut: async () => {
      peak = Math.max(peak, ++active);
      if (active === 4) started.resolve();
      await gate.promise;
      active--;
    }
  });
  const unique = i => markdown({ data: Buffer.concat([bytes, Buffer.from([i])]).toString('base64') });
  const sends = Array.from({ length: 69 }, (_, i) => send(unique(i), 'strict'));
  await started.promise;
  gate.resolve();
  const results = await Promise.all(sends);
  assert.equal(peak, 4);
  assert.equal(requests.length, 68);
  assert.equal(results.filter(r => r.value[0].media?.reason === 'MEDIA_QUOTA_EXCEEDED').length, 1);
  assert.equal((await send(unique(70))).value[0].code, ResultCode.Ok);
});

test('shared PUT rejection keeps each original error, backs off and permits recovery', async t => {
  const { send, requests, app, storage } = await setup(t, { status: 503 });
  const results = await Promise.all(Array.from({ length: 8 }, () => send(markdown(), 'strict')));
  assert.equal(requests.length, 1);
  for (const r of results) {
    assert.equal(r.messages.length, 0);
    assert.equal(r.value[0].media.reason, 'MEDIA_QUOTA_EXCEEDED');
  }
  for (let i = 0; i < 3; i++) await send(markdown(), 'strict');
  assert.equal(requests.length, 3);
  app.configure({ media: { storage: { ...storage, accessKeyId: 'changed' } } });
  await send(markdown(), 'strict');
  assert.equal(requests.length, 4);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 4000);
  app.configure({ media: { storage } });
  await send(markdown(), 'strict');
  assert.equal(requests.length, 5);
});

test('empty S3 send receipts are explicit failures in hooks and direct sends, never retried', async t => {
  const { app, send, run, requests } = await setup(t);
  let calls = 0;
  for (const action of ['message.send', 'message.send.channel'])
    app.actions.on(action, () => {
      calls++;
      return [];
    });
  const normal = await send();
  const direct = await run(() => MessageDirect.create().sendToChannel({ SpaceId: 'GROUP:g', BotId: 'bot', format: markdown() }));
  for (const r of [normal, direct]) {
    assert.equal(r.value.length, 1);
    assert.equal(r.value[0].code, ResultCode.Fail);
    assert.equal(r.value[0].media.stage, 'send');
    assert.deepEqual(r.value[0].media.resources, []);
  }
  assert.equal(calls, 2);
  assert.equal(requests.length, 2);
});

test('queued file reads reuse overlapping uploads by bytes, even across paths, without caching changes', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'media-files-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const paths = [join(dir, 'one.png'), join(dir, 'two.png')];
  for (const file of paths) await writeFile(file, bytes);
  const { send, requests } = await setup(t, { md: { upload: false } });
  const sent = await Promise.all(Array.from({ length: 16 }, (_, i) => send(markdown({ filePath: paths[i % 2] }))));
  assert.equal(requests.length, 1);
  const url = 'https://cdn.example.org/prefix' + requests[0].url.slice('/test-images'.length);
  assert.ok(sent.every(r => r.messages[0].nodes[0].value[0].value === url));
  const changed = Buffer.concat([bytes, Buffer.from('changed')]);
  await writeFile(paths[0], changed);
  await send(markdown({ filePath: paths[0] }));
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].body, changed);
});

test('S3 failure falls back to a single image and a single keyboard, never replays the image', async t => {
  const { send, requests } = await setup(t, { status: 403, rules: { image: { buttonGroup: false }, markdown: { buttonGroup: true } } });
  const input = markdown().addButtonGroup(Format.createButtonGroup().addButton('菜单', '/menu'));
  const result = await send(input);
  assert.equal(requests.length, 1);
  assert.equal(result.messages.length, 2);
  assert.equal(result.messages[0].nodes[0].type, 'Image');
  assert.ok(result.messages[1].nodes.every(node => node.type !== 'Image'));
  assert.equal(result.actions.filter(action => action.name === 'message.send').length, 2);
});

test('a lost response after S3 preparation reports an ambiguous send without retry', async t => {
  const { send, requests, app } = await setup(t);
  let calls = 0;
  app.actions.on('message.send', () => {
    calls++;
    throw new Error('connection lost');
  });
  const result = await send();
  assert.equal(calls, 1);
  assert.equal(requests.length, 1);
  assert.equal(result.value[0].code, ResultCode.Fail);
  assert.equal(result.value[0].media.stage, 'send');
});

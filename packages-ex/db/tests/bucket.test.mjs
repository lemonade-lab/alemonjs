import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { getConfig, shutdownLogger, withEventContext } from 'alemonjs';
import { BucketError, createPersistentBucketStore, createTemporaryBucketStore } from '@alemonjs/db';

const dir = mkdtempSync(join(tmpdir(), 'db-buckets-'));
process.env.CFG_PATH = join(dir, 'config.yaml');
const config = getConfig();
const objects = new Map();
const requests = [];
let respond;
const server = createServer(async (req, res) => {
  const { pathname, searchParams } = new URL(req.url, 'http://localhost');
  const path = decodeURIComponent(pathname);
  const parts = [];
  for await (const part of req) parts.push(part);
  requests.push({ method: req.method, path, authorization: req.headers.authorization, type: req.headers['content-type'] });
  if (respond) return respond(req, res, Buffer.concat(parts), path);
  if (path.startsWith('/denied/')) {
    res.writeHead(403, { 'content-type': 'application/xml' });
    return res.end('<Error><Code>AccessDenied</Code><Message>test-secret</Message></Error>');
  }
  if (searchParams.has('list-type')) {
    const prefix = searchParams.get('prefix');
    const cursor = searchParams.get('continuation-token');
    const keys = [...objects.keys()].filter(key => key.startsWith(path + prefix)).sort();
    const start = cursor === 'next+/=' ? 1 : 0;
    const page = keys.slice(start, start + Number(searchParams.get('max-keys')));
    const more = start + page.length < keys.length;
    res.setHeader('Content-Type', 'application/xml');
    return res.end(
      '<ListBucketResult><IsTruncated>' +
        more +
        '</IsTruncated>' +
        page
          .map(
            key =>
              '<Contents><Key>' +
              key.slice(path.length) +
              '</Key><Size>' +
              objects.get(key).length +
              '</Size><ETag>abc</ETag><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>'
          )
          .join('') +
        (more ? '<NextContinuationToken>next+/=</NextContinuationToken>' : '') +
        '</ListBucketResult>'
    );
  }
  if (req.method === 'PUT') {
    objects.set(path, Buffer.concat(parts));
    res.setHeader('ETag', '"abc"');
    return res.end();
  }
  if (req.method === 'DELETE') {
    objects.delete(path);
    res.writeHead(204);
    return res.end();
  }
  if (!objects.has(path)) {
    res.writeHead(404);
    return res.end('<Error><Code>NoSuchKey</Code></Error>');
  }
  res.end(objects.get(path));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
after(async () => {
  await new Promise(resolve => server.close(resolve));
  config.dispose();
  await shutdownLogger();
  rmSync(dir, { recursive: true, force: true });
});

const s3 = bucket => ({
  endpoint: 'http://127.0.0.1:' + server.address().port + '/',
  bucket,
  region: 'us-east-1',
  accessKeyId: 'access-' + bucket,
  secretAccessKey: 'test-secret'
});
const media = { storage: { ...s3('framework'), publicUrl: 'https://cdn.example.org/files/' } };
const temporary = () => createTemporaryBucketStore('demo');

test('persistent store requires independent credentials even with both temporary options configured', () => {
  config.saveValue({ media, db: { s3: { temporary: s3('scratch') } } });
  assert.throws(() => createPersistentBucketStore('demo'), /db.s3.persistent/);
  config.saveValue({ media, db: { s3: { persistent: { bucket: 'archive' } } } });
  assert.throws(() => createPersistentBucketStore('demo'), /db.s3.persistent/);
  config.saveValue({ db: { s3: { persistent: s3('archive') } } });
  assert.throws(temporary, /临时存储未启用/);
  assert.throws(() => createPersistentBucketStore({ mode: 'temporary' }), /无效的插件名称/);
  assert.equal(requests.length, 0);
});

test('temporary mode inherits only when omitted and binds configuration once', async () => {
  config.saveValue({ media });
  const inherited = temporary();
  assert.equal(inherited.source, 'media.storage');
  config.saveValue({ media, db: { s3: { temporary: s3('scratch') } } });
  const own = temporary();
  assert.equal(own.source, 'db.s3.temporary');
  await inherited.put('x', 'public');
  assert.equal(requests.at(-1).path, '/framework/alemonjs/temp/db/demo/x');
  assert.match(requests.at(-1).authorization, /Credential=access-framework\//);
  await own.put('x', 'private');
  assert.equal(requests.at(-1).path, '/scratch/alemonjs/temp/db/demo/x');
  assert.match(requests.at(-1).authorization, /Credential=access-scratch\//);
  assert.equal(inherited.publicUrl('图 #1.png'), 'https://cdn.example.org/files/alemonjs/temp/db/demo/%E5%9B%BE%20%231.png');
  assert.throws(() => own.publicUrl('x'), /publicUrl/);
  for (const value of [false, null, {}, { ...s3('scratch'), endpoint: 'https://id:password@example.org' }]) {
    config.saveValue({ media, db: { s3: { temporary: value } } });
    assert.throws(temporary);
  }
});

test('same physical bucket keeps persistent, temporary and other plugin keys apart', async () => {
  config.saveValue({ db: { s3: { persistent: s3('same'), temporary: s3('same') } } });
  assert.throws(() => createPersistentBucketStore(), /显式传入插件名称/);
  const store = withEventContext(
    {},
    () => {},
    () => createPersistentBucketStore(),
    { appName: '@team/game' }
  );
  const temp = createTemporaryBucketStore('@team/game');
  const other = createPersistentBucketStore('@team/game2');
  const key = '玩家/42 #1.png';
  const bytes = Buffer.from([0, 1, 2, 255]);
  assert.equal(store.mode, 'persistent');
  assert.equal(store.prefix, 'alemonjs/db/@team/game/');
  assert.deepEqual(await store.put(key, bytes, 'image/png'), { key, size: 4, etag: '"abc"' });
  assert.equal(requests.at(-1).type, 'image/png');
  await temp.put(key, 'temporary');
  await other.put(key, 'other');
  assert.deepEqual(await createPersistentBucketStore('@team/game').get(key), bytes);
  assert.equal((await other.get(key)).toString(), 'other');
  assert.equal(await store.exists(key), true);
  assert.equal(await temp.delete(key), true);
  assert.equal(await temp.get(key), null);
  assert.equal(await temp.exists(key), false);
  assert.deepEqual(await store.get(key), bytes);
  const signed = new URL(await store.signedUrl(key, 60));
  assert.equal(decodeURIComponent(signed.pathname), '/same/alemonjs/db/@team/game/' + key);
  assert.equal(signed.searchParams.get('X-Amz-Expires'), '60');
  assert.ok(signed.searchParams.get('X-Amz-Signature'));
  assert.equal(signed.href.includes('test-secret'), false);
});

test('paginated listing returns only plugin-relative keys under requested prefix', async () => {
  config.saveValue({ '@alemonjs/db': { s3: { persistent: s3('archive') } } });
  const store = createPersistentBucketStore('demo');
  await Promise.all(['dir/one', 'dir/two', 'elsewhere'].map(key => store.put(key, '123')));
  await createPersistentBucketStore('other').put('dir/three', '123');
  const first = await store.list({ prefix: 'dir/', limit: 1 });
  assert.equal(first.items[0].key, 'dir/one');
  assert.equal(first.items[0].size, 3);
  assert.equal(first.cursor, 'next+/=');
  const last = await store.list({ prefix: 'dir/', limit: 1, cursor: first.cursor });
  assert.deepEqual(
    last.items.map(item => item.key),
    ['dir/two']
  );
  assert.ok(!last.cursor);
  assert.equal((await store.list()).items.length, 3);
});

test('path validation rejects invalid namespaces and keys before I/O', async () => {
  config.saveValue({ db: { s3: { persistent: s3('archive') } } });
  const count = requests.length;
  assert.throws(() => createPersistentBucketStore('../escape'));
  const store = createPersistentBucketStore('demo');
  for (const key of ['../data', '/absolute', 'a/./b', 'a//b', '\\x', 'C:/x', '%2e%2e/file', '', 'x'.repeat(1024)]) {
    await assert.rejects(store.put(key, 'x'), /相对路径/);
    await assert.rejects(store.delete(key), /相对路径/);
  }
  await assert.rejects(store.list({ prefix: '../' }));
  await assert.rejects(store.list({ limit: 0 }));
  await assert.rejects(store.signedUrl('x', 604801));
  assert.equal(requests.length, count);
});

test('provider errors never switch buckets, disclose provider bodies or masquerade as missing files', async () => {
  config.saveValue({ media, db: { s3: { temporary: s3('denied'), persistent: s3('denied') } } });
  const start = requests.length;
  for (const store of [temporary(), createPersistentBucketStore('demo')]) {
    for (const fn of [() => store.put('x', 'secret'), () => store.get('x'), () => store.exists('x'), () => store.delete('x'), () => store.list()]) {
      await assert.rejects(fn(), error => error.status === 403 && !String(error).includes('test-secret'));
    }
  }
  assert.equal(requests.length - start, 10);
  assert.ok(requests.slice(start).every(r => r.path.startsWith('/denied/')));
});

function fixture(t, handler) {
  config.saveValue({ media, db: { s3: { persistent: s3('test'), temporary: s3('test') } } });
  respond = handler;
  t.after(() => {
    respond = undefined;
  });
  return createPersistentBucketStore('demo');
}

test('configuration precedence is per mode and explicit overrides never merge credentials', async () => {
  const legacy = value => ({ media, '@alemonjs/db': { s3: { temporary: value } }, db: { s3: { persistent: s3('archive') } } });
  for (const value of [false, null, {}, { bucket: 'partial' }]) {
    config.saveValue(legacy(value));
    assert.throws(temporary);
  }
  config.saveValue(legacy(s3('legacy')));
  const store = temporary();
  assert.equal(store.source, '@alemonjs/db.s3.temporary');
  await store.put('x', 'x');
  assert.match(requests.at(-1).authorization, /Credential=access-legacy\//);
  config.saveValue({ media, '@alemonjs/db': { s3: { persistent: s3('legacy'), temporary: s3('legacy') } }, db: { s3: { temporary: false } } });
  assert.throws(temporary);
  assert.equal(createPersistentBucketStore('demo').source, '@alemonjs/db.s3.persistent');
  for (const block of [false, null, [], { persistent: {} }]) {
    config.saveValue({ '@alemonjs/db': { s3: { persistent: s3('legacy') } }, db: { s3: block } });
    assert.throws(() => createPersistentBucketStore('demo'));
  }
});

test('whitespace aliases are rejected by every key operation before I/O', async () => {
  config.saveValue({ media });
  const store = temporary();
  const start = requests.length;
  for (const key of ['spaces/f ', 'x/\ud800', ' spaces/f', 'x/ y', 'x /y', 'x/　']) {
    assert.throws(() => store.publicUrl(key));
    for (const call of [
      store.get,
      store.getWithETag,
      store.exists,
      store.delete,
      store.signedUrl,
      k => store.put(k, 'x'),
      k => store.update(k, () => ''),
      prefix => store.list({ prefix })
    ]) {
      await assert.rejects(call(key), /相对路径/);
    }
  }
  assert.equal(requests.length, start);
});

test('404 requires object evidence, HEAD without code is confirmed and partial reads fail', async t => {
  const store = fixture(t, (req, res, _, path) => {
    const key = path.split('/').at(-1);
    if (key === 'partial') return res.writeHead(206).end('partial');
    if (key === 'header') return res.writeHead(404, { 'x-amz-error-code': 'NoSuchBucket' }).end();
    res.writeHead(404);
    res.end(key === 'unknown' ? 'proxy' : '<Error><Code>' + (key === 'missing' ? 'NoSuchKey' : 'NoSuchBucket') + '</Code></Error>');
  });
  for (const method of [store.exists, store.get]) {
    for (const key of ['bucket', 'header']) await assert.rejects(method(key), { code: 'BUCKET_NOT_FOUND', status: 404 });
    await assert.rejects(method('partial'), { code: 'INVALID_RESPONSE', status: 206 });
    await assert.rejects(method('unknown'), { code: 'INVALID_RESPONSE', status: 404 });
  }
  assert.equal(await store.exists('missing'), false);
  assert.equal(await store.get('missing'), null);
});

test('invalid XML, duplicate or unsafe keys and broken cursors fail within one LIST request', async t => {
  let body;
  const store = fixture(t, (_, res) => res.end(body));
  const row = key => '<Contents><Key>' + key + '</Key><Size>1</Size><ETag>"abc"</ETag><LastModified>2026-01-01T00:00:00Z</LastModified></Contents>';
  const page = (rows, next = '') =>
    '<ListBucketResult><IsTruncated>' +
    Boolean(next) +
    '</IsTruncated>' +
    rows +
    (next ? '<NextContinuationToken>' + next + '</NextContinuationToken>' : '') +
    '</ListBucketResult>';
  const item = row(store.prefix + 'f');
  for (const invalid of [
    '<html/>',
    '<ListBucketResult>',
    '<ListBucketResult/>',
    page('', 'next'),
    page(item, 'same'),
    page(item + item),
    page(row('other/f')),
    page(row(store.prefix + 'f ')),
    page(row(store.prefix + 'f&#32;')),
    page(item.replace('1</Size>', 'abc</Size>')),
    page(item, 'next').replace('<NextContinuationToken>next</NextContinuationToken>', '')
  ]) {
    body = invalid;
    const start = requests.length;
    await assert.rejects(store.list({ cursor: 'same' }), { code: 'INVALID_RESPONSE' });
    assert.equal(requests.length - start, 1);
  }
  body = page(row(store.prefix + 'a &amp; b'));
  assert.equal((await store.list()).items[0].key, 'a & b');
});

test('same key FIFO includes reads and deletes across instances and survives failed jobs', async t => {
  let value;
  const seen = [];
  const store = fixture(t, async (req, res, body) => {
    seen.push(req.method + body);
    if (body.toString() === 'first') await new Promise(resolve => setTimeout(resolve, 35));
    if (body.toString() === 'bad') return res.writeHead(403).end();
    if (req.method === 'PUT') value = body;
    if (req.method === 'DELETE') value = undefined;
    res.end(req.method === 'GET' ? value : undefined);
  });
  const other = createPersistentBucketStore('demo');
  const mutable = Buffer.from('last');
  const ops = [
    store.put('a', 'first'),
    assert.rejects(other.put('a', 'bad'), { code: 'ACCESS_DENIED' }),
    store.delete('a'),
    other.put('a', mutable),
    store.get('a')
  ];
  mutable.fill(0);
  assert.equal((await Promise.all(ops)).at(-1).toString(), 'last');
  assert.deepEqual(seen, ['PUTfirst', 'PUTbad', 'DELETE', 'PUTlast', 'GET']);
});

test('conditional updates serialize 16 increments, detect external changes and never replay callbacks', async t => {
  let version = 0,
    value,
    conflict = false;
  const conditions = [];
  const store = fixture(t, (req, res, body) => {
    const etag = '"' + version + '"';
    if (req.method === 'GET') {
      if (!version) return res.writeHead(404).end('<Error><Code>NoSuchKey</Code></Error>');
      return res.writeHead(200, { ETag: etag }).end(value);
    }
    const match = req.headers['if-match'];
    const create = req.headers['if-none-match'];
    conditions.push([match, create, req.headers.authorization]);
    if (conflict) return res.writeHead(409).end();
    if ((create && version) || (match && match !== etag)) return res.writeHead(412).end();
    value = body.toString();
    res.writeHead(200, { ETag: '"' + ++version + '"' }).end();
  });
  const other = createPersistentBucketStore('demo');
  await Promise.all(Array.from({ length: 16 }, (_, i) => (i % 2 ? store : other).update('counter', data => String(Number(data?.toString() ?? 0) + 1))));
  const snapshot = await store.getWithETag('counter');
  assert.equal(snapshot.data.toString(), '16');
  assert.equal(snapshot.etag, '"16"');
  assert.equal(conditions[0][1], '*');
  assert.match(conditions[0][2], /SignedHeaders=[^,]*if-none-match/);
  assert.equal(conditions[1][0], '"1"');
  assert.match(conditions[1][2], /SignedHeaders=[^,]*if-match/);
  await assert.rejects(store.put('counter', 'bad', { ifNoneMatch: '*' }), { code: 'VERSION_CONFLICT', status: 412 });
  version++;
  await assert.rejects(store.put('counter', 'bad', { ifMatch: snapshot.etag }), { code: 'VERSION_CONFLICT', status: 412 });
  let calls = 0;
  conflict = true;
  await assert.rejects(
    store.update('counter', () => {
      calls++;
      return 'bad';
    }),
    { code: 'VERSION_CONFLICT', status: 409 }
  );
  assert.equal(calls, 1);
  await assert.rejects(
    store.update('counter', () => {
      throw new Error('caller');
    }),
    /caller/
  );
  for (const options of [
    { ifMatch: undefined },
    { ifNoneMatch: undefined },
    { ifmatch: 'wrong' },
    { ifMatch: '' },
    { ifMatch: '*' },
    { ifMatch: '"v"', ifNoneMatch: '*' },
    { ifNoneMatch: 'x' }
  ])
    await assert.rejects(store.put('counter', 'bad', options));
  await assert.rejects(
    store.update('counter', async () => {
      throw new Error('async');
    }),
    /同步/
  );
  assert.equal(conditions.length, 19);
  assert.equal(value, '16');
});

test('missing ETag prevents blind updates', async t => {
  const store = fixture(t, (_, res) => res.end('value'));
  const start = requests.length;
  await assert.rejects(
    store.update('x', () => ''),
    { code: 'INVALID_RESPONSE' }
  );
  assert.equal(requests.length - start, 1);
});

test('lost acknowledgements, timeouts and server failures are distinguished and never replayed', async t => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => timeout(ms === 30000 ? 100 : ms));
  const store = fixture(t, (req, res, _, path) => {
    if (path.endsWith('lost')) return req.socket.destroy();
    if (path.endsWith('slow')) return;
    res.writeHead(503).end('test-secret');
  });
  const start = requests.length;
  for (const key of ['lost', 'slow', 'failed']) {
    for (const fn of [() => store.put(key, 'value'), () => store.delete(key)]) {
      await assert.rejects(fn(), error => error instanceof BucketError && error.code === 'WRITE_UNCERTAIN' && !String(error).includes('test-secret'));
    }
  }
  await assert.rejects(store.get('slow'), { code: 'REQUEST_TIMEOUT' });
  await assert.rejects(store.get('failed'), { code: 'SERVICE_ERROR', status: 503 });
  await assert.rejects(store.get('lost'), { code: 'NETWORK_ERROR' });
  assert.equal(requests.length - start, 9);
});

test('all instances share concurrency and queue limits and recover after saturation', async t => {
  let active = 0,
    peak = 0;
  const store = fixture(t, async (_, res) => {
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    res.end();
  });
  const temp = temporary();
  const results = await Promise.allSettled(Array.from({ length: 140 }, (_, i) => (i % 2 ? store.get(String(i)) : temp.put(String(i), 'a'))));
  const rejected = results.filter(x => x.status === 'rejected');
  assert.equal(rejected.length, 4);
  assert.ok(rejected.every(x => x.reason.code === 'QUEUE_FULL'));
  assert.equal(peak, 8);
  await store.put('after', 'x');
});

test('invalid ETags never reach callbacks and interrupted response streams do not yield partial data', async t => {
  const store = fixture(t, (_, res, body, path) => {
    res.writeHead(200, { ETag: 'W/"abc"' });
    if (path.endsWith('broken')) {
      res.write('incomplete');
      setImmediate(() => res.destroy());
      return;
    }
    res.end('complete');
  });
  const start = requests.length;
  await assert.rejects(
    store.update('invalid', () => assert.fail('unsafe update')),
    { code: 'INVALID_RESPONSE' }
  );
  await assert.rejects(store.get('broken'), { code: 'NETWORK_ERROR' });
  assert.equal((await store.get('invalid')).toString(), 'complete');
  assert.equal(requests.length - start, 3);
});

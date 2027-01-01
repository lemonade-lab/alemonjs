// Separate workers exercise a real process boundary without touching the host service.
import assert from 'node:assert/strict';
import { Agent, createServer, get } from 'node:http';
import { performance } from 'node:perf_hooks';
import { TextDecoder } from 'node:util';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import Koa from 'koa';
import { generationStats } from '../lib/application/runtime/load-modules/app-import.js';
import { loadAppPackage, reloadAppPackage, shutdownLogger } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
import router from '../lib/application/runtime/http/routers/router.js';
import { consoleSession } from './console-session.mjs';

async function expectUsers(expected) {
  for (let i = 0; i < 400 && generationStats().users !== expected; i++) await delay(5);
  assert.equal(generationStats().users, expected);
}

async function worker(name) {
  const app = createTestApp();
  const routes = router.routes();
  let server;
  try {
    await app.run(() => loadAppPackage(name));
    for (let i = 0; i < Number(process.env.ALEMON_APP_RELOAD_LIMIT); i++) {
      await app.run(() => reloadAppPackage(name));
    }
    await assert.rejects(
      app.run(() => reloadAppPackage(name)),
      { code: 'ALEMON_APP_RELOAD_LIMIT' }
    );
    const token = await consoleSession();
    const http = new Koa();
    const errors = [];
    http.on('error', (error, ctx) => {
      if (ctx?.query.stream !== 'abort' || error.code !== 'ERR_STREAM_PREMATURE_CLOSE') errors.push(error);
    });
    server = http.use((ctx, next) => app.run(() => routes(ctx, next))).listen(0, '127.0.0.1');
    await once(server, 'listening');
    process.send({ port: server.address().port, token });
    let [command] = await once(process, 'message');
    while (command === 'sample') {
      const { rss, heapUsed } = process.memoryUsage();
      process.send({ rss, heapUsed, at: performance.timeOrigin + performance.now() });
      [command] = await once(process, 'message');
    }
    assert.equal(command, 'drain');
    if (globalThis.releaseRequest) await expectUsers(3);
    const done = new Promise(resolve => server.close(resolve));
    process.send({ phase: 'draining', peakKiB: process.resourceUsage().maxRSS });
    if (globalThis.releaseRequest) {
      const [release] = await once(process, 'message');
      assert.equal(release, 'release');
      await expectUsers(2);
      globalThis.releaseRequest();
      await expectUsers(1);
      process.send('stream-only');
      const [finish] = await once(process, 'message');
      assert.equal(finish, 'finish');
      globalThis.endStream();
    }
    await done;
    await expectUsers(0);
    assert.deepEqual(errors, []);
  } finally {
    server?.closeAllConnections();
    await app.dispose();
    await shutdownLogger();
  }
}

// The parent generates identical traffic for each worker count. Each burst
// includes slow requests, continuous guards and gaps in the directory tree.
async function mixed(workers, count) {
  const agent = new Agent({ keepAlive: true });
  const samples = [];
  async function burst(n) {
    let cursor = 0;
    await Promise.all(
      Array.from({ length: 128 }, async () => {
        while (cursor < n) {
          const i = cursor++;
          const target = workers[(i + Math.floor(i / 10)) % workers.length];
          const route = i % 10 < 7 ? 'status' : i % 10 < 9 ? 'deep/a/b/status' : 'gap/a/b/status';
          const start = performance.now();
          await new Promise((resolve, reject) => {
            const req = get(target.base + route + (i % 20 === 0 ? '?slow=1' : ''), { agent, headers: target.headers }, response => {
              let body = '';
              response.setEncoding('utf8');
              response.on('data', part => {
                body += part;
              });
              response.on('error', reject);
              response.on('end', () => {
                if (response.statusCode === 200 && body === target.version) resolve();
                else reject(Error('Incorrect version or failed guard: ' + response.statusCode));
              });
            });
            req.on('error', reject);
            req.setTimeout(15000, () => req.destroy(Error('Mixed traffic timeout')));
          });
          samples.push(performance.now() - start);
        }
      })
    );
  }
  try {
    await burst(512);
    samples.length = 0;
    const start = performance.now();
    for (let i = 0; i < 4; i++) await burst(count / 4);
    const elapsed = performance.now() - start;
    samples.sort((a, b) => a - b);
    assert.equal(samples.length, count);
    console.log('MIXED', workers.length, count, Math.round((count * 1000) / elapsed), samples[Math.ceil(count * 0.99) - 1].toFixed(2));
  } finally {
    agent.destroy();
  }
}

async function openStream(worker, kind) {
  const response = await fetch(worker.base + 'deep/a/b/status?stream=' + kind, { headers: worker.headers });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const prefix = 'start-' + worker.version;
  let first = '';
  while (first.length < prefix.length) {
    const chunk = await reader.read();
    assert.equal(chunk.done, false);
    first += decoder.decode(chunk.value);
  }
  assert.equal(first, prefix);
  return reader;
}

async function idleConnection(worker, agent) {
  let socket;
  for (let i = 0; i < 2; i++) {
    const request = get(worker.base + 'status', { headers: worker.headers, agent });
    const [response] = await once(request, 'response');
    assert.equal(response.statusCode, 200);
    if (socket) assert.equal(response.socket, socket);
    socket = response.socket;
    response.resume();
    await once(response, 'end');
  }
  return { closed: once(socket, 'close') };
}

// Loopback-only fixture. A request keeps the upstream chosen at admission,
// including when the active process changes while the response is streaming.
async function frontDoor() {
  let active;
  const headers = { Authorization: 'Bearer ' + randomUUID() };
  const server = createServer((req, res) => {
    if (req.headers.authorization !== headers.Authorization || !active) {
      res.writeHead(401).end();
      return;
    }
    const worker = active;
    const path = req.url;
    if (!['/status', '/status?hold=1', '/deep/a/b/status?stream=keep', '/deep/a/b/status?stream=abort'].includes(path)) {
      res.writeHead(404).end();
      return;
    }
    const upstream = get(worker.base + path.slice(1), { headers: worker.headers, agent: false }, response => {
      res.writeHead(response.statusCode, { 'x-test-version': worker.version });
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    res.once('close', () => upstream.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port + '/';
  return {
    base,
    headers,
    get version() {
      return active.version;
    },
    async promote(worker) {
      assert.equal(await worker.request(), worker.version);
      active = worker;
    },
    async request(suffix = '') {
      const response = await fetch(base + 'status' + suffix, { headers });
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.equal(body, response.headers.get('x-test-version'));
      return body;
    },
    close() {
      const closed = new Promise(resolve => server.close(resolve));
      server.closeAllConnections();
      return closed;
    }
  };
}

async function verify() {
  const count = Number(process.env.ALEMON_ROTATION_REQUESTS ?? 0);
  assert.ok(Number.isSafeInteger(count) && count >= 0 && count % 4 === 0);
  const rounds = Number(process.env.ALEMON_ROTATION_ROUNDS ?? 1);
  const limit = Number(process.env.ALEMON_ROTATION_LIMIT ?? 1);
  assert.ok(Number.isSafeInteger(rounds) && rounds > 0);
  assert.ok(Number.isSafeInteger(limit) && limit > 0);
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const children = [];
  const dirs = [];
  async function start(version) {
    const name = 'rotation-' + randomUUID();
    const dir = fileURLToPath(new URL('../node_modules/' + name + '/', import.meta.url));
    dirs.push(dir);
    await mkdir(join(dir, 'route/api'), { recursive: true });
    await writeFile(join(dir, 'package.json'), JSON.stringify({ type: 'module', main: 'index.js' }));
    await writeFile(
      join(dir, 'index.js'),
      `import {defineChildren} from '${import.meta.resolve('alemonjs')}';
      export default defineChildren({onReady(){if ('${version}'==='broken') throw Error('rotation startup failed')}})`
    );
    for (const path of ['', 'deep', 'deep/a', 'deep/a/b', 'gap/a/b']) {
      const folder = join(dir, 'route/api', path);
      await mkdir(folder, { recursive: true });
      await writeFile(
        join(folder, '_middleware.js'),
        `export default async (ctx,next)=>{
        ctx.state.layers=(ctx.state.layers||'')+'${version}/';await next()
      }`
      );
    }
    for (const [path, depth] of [
      ['', 1],
      ['deep/a/b', 4],
      ['gap/a/b', 2]
    ]) {
      await writeFile(
        join(dir, 'route/api', path, 'status.js'),
        `import {PassThrough} from 'node:stream';
      export async function GET(ctx) {
        if(ctx.state.layers!=='${version}/'.repeat(${depth}))throw Error('guard mismatch')
        if(ctx.query.stream){
          const stream=ctx.body=new PassThrough()
          if(ctx.query.stream==='keep') globalThis.endStream=()=>stream.end('end-${version}')
          stream.write('start-${version}')
          return
        }
        if(ctx.query.hold)await new Promise(resolve=>{globalThis.releaseRequest=resolve;process.send('held')})
        if(ctx.query.slow)await new Promise(resolve=>setTimeout(resolve,25))
        ctx.body='${version}'
      }`
      );
    }
    const child = fork(fileURLToPath(import.meta.url), [name], {
      timeout: 180000,
      env: { ...process.env, ALEMON_APP_RELOAD_LIMIT: String(limit), LOG_FILE: 'false', LOG_LEVEL: 'off' }
    });
    const exit = once(child, 'exit').then(([code]) => code);
    children.push({ child, exit });
    const message = () =>
      Promise.race([
        once(child, 'message', { signal: AbortSignal.timeout(30000) }).then(([value]) => value),
        exit.then(code => {
          throw Error('worker exited before responding: ' + code);
        })
      ]);
    const result = await message();
    if (version === 'broken') {
      assert.equal(result, 'startup failed');
      assert.equal(await exit, 1);
      return;
    }
    assert.ok(result.port);
    const base = 'http://127.0.0.1:' + result.port + '/apps/' + name + '/api/';
    const headers = { Authorization: 'Bearer ' + result.token };
    async function request(suffix = '') {
      const response = await fetch(base + 'status' + suffix, { headers: { ...headers, Connection: 'close' } });
      assert.equal(response.status, 200);
      return response.text();
    }
    async function sample() {
      const result = message();
      child.send('sample');
      const usage = await result;
      assert.ok(usage.rss > 0 && usage.heapUsed > 0);
      return usage;
    }
    return { child, exit, request, version, base, headers, sample, message };
  }
  const front = await frontDoor();
  try {
    let old = await start('old');
    await front.promote(old);
    const unauthorized = await fetch(front.base + 'status');
    assert.equal(unauthorized.status, 401);
    await unauthorized.text();
    assert.equal(await front.request(), old.version);
    const [duringFailure] = await Promise.all([Promise.all(Array.from({ length: 16 }, () => front.request())), start('broken')]);
    assert.ok(duringFailure.every(value => value === old.version));
    assert.equal(await front.request(), old.version);
    for (let i = 1; i <= rounds; i++) {
      const held = old.message();
      const pending = front.request('?hold=1');
      await Promise.race([held, pending.then(() => assert.fail('request completed before release'))]);
      assert.equal(await held, 'held');
      const next = await start('new-' + i);
      assert.equal(await next.request(), next.version);
      if (count && i === 1) {
        const peer = await start(next.version);
        for (const group of [[next], [next, peer], [next, peer], [next]]) await mixed(group, count);
        peer.child.send('drain');
        assert.equal(await peer.exit, 0);
      }
      if (rounds > 1) {
        const [a, b] = await Promise.all([old.sample(), next.sample()]);
        console.log('OVERLAP', i, a.rss + b.rss, a.heapUsed + b.heapUsed, Math.abs(a.at - b.at).toFixed(2));
      }
      const keep = await openStream(front, 'keep');
      const abort = await openStream(front, 'abort');
      const idle = await idleConnection(old, agent);
      assert.equal(await front.request(), old.version);
      // Issue traffic concurrently with the health probe. Once promotion
      // resolves, newly submitted requests must only reach the new version.
      const [during] = await Promise.all([Promise.all(Array.from({ length: 32 }, () => front.request())), front.promote(next)]);
      assert.ok(during.every(value => value === old.version || value === next.version));
      const after = await Promise.all(Array.from({ length: 16 }, () => front.request()));
      assert.ok(after.every(value => value === next.version));
      const draining = old.message();
      old.child.send('drain');
      const info = await draining;
      assert.equal(info.phase, 'draining');
      assert.equal(await front.request(), next.version);
      assert.equal(old.child.exitCode, null);
      await idle.closed;
      await abort.cancel();
      const streamOnly = old.message();
      old.child.send('release');
      const [body, phase] = await Promise.all([pending, streamOnly]);
      assert.equal(body, old.version);
      assert.equal(phase, 'stream-only');
      assert.equal(old.child.exitCode, null);
      assert.equal(await front.request(), next.version);
      old.child.send('finish');
      let tail = '';
      const decoder = new TextDecoder();
      for (;;) {
        const chunk = await keep.read();
        if (chunk.done) break;
        tail += decoder.decode(chunk.value);
      }
      assert.equal(tail, 'end-' + old.version);
      assert.equal(await old.exit, 0);
      assert.equal(await front.request(), next.version);
      if (rounds > 1) console.log('DRAINED', i, limit, info.peakKiB);
      old = next;
    }
    old.child.send('drain');
    assert.equal(await old.exit, 0);
    console.log('ROTATION pass');
  } finally {
    agent.destroy();
    await front.close();
    for (const { child } of children) if (child.exitCode === null) child.kill();
    await Promise.all(children.map(item => item.exit));
    for (const dir of dirs) await rm(dir, { recursive: true, force: true });
    await shutdownLogger();
  }
}

if (process.argv[2]) {
  try {
    await worker(process.argv[2]);
  } catch (error) {
    process.exitCode = 1;
    if (!String(error).includes('rotation startup failed')) throw error;
    await new Promise(resolve => process.send('startup failed', resolve));
  } finally {
    process.disconnect();
  }
} else {
  await verify();
}

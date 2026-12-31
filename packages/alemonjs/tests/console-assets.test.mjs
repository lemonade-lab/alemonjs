import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import test from 'node:test';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import Koa from 'koa';
import { shutdownLogger } from 'alemonjs';
import router from '../lib/application/runtime/http/routers/router.js';

const root = new URL('../dist/', import.meta.url);

test(
  'panel assets negotiate encoding, never expand and revalidate without a body',
  {
    skip: !existsSync(new URL('index.html', root)) && 'Build @alemonjs/core-frontend first'
  },
  async t => {
    const server = new Koa().use(router.routes()).listen(0, '127.0.0.1');
    t.after(async () => {
      server.close();
      await shutdownLogger();
    });
    await once(server, 'listening');

    function get(path, encoding, headers = {}, method = 'GET') {
      return new Promise((resolve, reject) => {
        const req = request(
          {
            hostname: '127.0.0.1',
            port: server.address().port,
            path,
            method,
            headers: encoding ? { 'Accept-Encoding': encoding, ...headers } : headers
          },
          res => {
            const data = [];
            res.on('data', chunk => data.push(chunk));
            res.on('error', reject);
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data: Buffer.concat(data) }));
          }
        );
        req.on('error', reject);
        req.end();
      });
    }

    const totals = { identity: 0, br: 0, gzip: 0 };
    // The browser suite also checks that opening the overview loads no additional chunks.
    const initialFiles = new Set(['index.html', 'assets/index.js', 'assets/index.css', 'assets/console-bot.svg', 'assets/lemon.svg']);
    const initial = { ...totals };
    const roleFiles = { ...totals };
    const diagnostics = { ...totals };
    const roundTwo = { ...totals };
    const diagnosticFiles = ['Logs','Traces','Offline','Connections'].map(name => 'assets/' + name + '.js');
    const files = ['index.html', ...readdirSync(new URL('assets/', root)).map(name => 'assets/' + name)];
    for (const file of files) {
      const original = readFileSync(new URL(file, root));
      const path = file === 'index.html' ? '/' : '/' + file;
      for (const encoding of Object.keys(totals)) {
        const response = await get(path, encoding === 'identity' ? undefined : encoding);
        const codec = response.headers['content-encoding'];
        assert.equal(response.status, 200);
        assert.match(response.headers.vary, /Accept-Encoding/i);
        assert.equal(response.headers['cache-control'], 'no-cache');
        assert.equal(Number(response.headers['content-length']), response.data.length);
        if (codec) {
          assert.equal(codec, encoding);
          assert.ok(response.data.length < original.length);
        }
        assert.deepEqual(codec === 'br' ? brotliDecompressSync(response.data) : codec === 'gzip' ? gunzipSync(response.data) : response.data, original);
        totals[encoding] += response.data.length;
        if (['assets/Roles.js', 'assets/Roles.css'].includes(file)) roleFiles[encoding] += response.data.length;
        if (['assets/Operations.js','assets/Operations.css'].includes(file)) roundTwo[encoding]+=response.data.length;
        if (diagnosticFiles.includes(file)) diagnostics[encoding] += response.data.length;
        if (initialFiles.has(file)) initial[encoding] += response.data.length;
        assert.ok(response.headers.etag);
        const cached = await get(path, encoding, { 'If-None-Match': response.headers.etag });
        assert.equal(cached.status, 304);
        assert.equal(cached.data.length, 0);
      }
    }
    const js = '/assets/index.js';
    assert.equal((await get(js, 'gzip, deflate, br')).headers['content-encoding'], 'br');
    assert.equal((await get(js, 'gzip;q=1,br;q=0')).headers['content-encoding'], 'gzip');
    assert.equal((await get(js, 'gzip;q=0,br;q=0')).headers['content-encoding'], undefined);
    assert.equal((await get(js, 'identity;q=0,gzip;q=0,br;q=0')).status, 406);
    const head = await get(js, 'br', {}, 'HEAD');
    assert.equal(head.headers['content-encoding'], 'br');
    assert.equal(head.data.length, 0);
    const api = await get('/api/console/state', 'br');
    assert.equal(api.status, 401);
    assert.equal(api.headers['content-encoding'], undefined);
    assert.equal(api.headers['cache-control'], 'no-store');

    for (const file of diagnosticFiles) assert.ok(files.includes(file), file + ' must stay lazy');
    t.diagnostic(JSON.stringify({ initial, totals, roleFiles, diagnostics, roundTwo }));
    // Keep the pre-theme budget plus a bounded allowance for the event reply editor.
    const eventEditor = { identity: 3072, gzip: 768, br: 640 };
    const operations = { identity: 13312, gzip: 5120, br: 4352 };
    for (const [encoding, limit] of Object.entries({ identity: 117753, gzip: 40732, br: 37139 })) {
      assert.ok(initial[encoding] <= limit + eventEditor[encoding] + operations[encoding], `Initial panel ${encoding} exceeds budget`);
      // Dedicated lazy role manager. Never borrow this allowance for the initial bundle.
      assert.ok(roleFiles[encoding] > 0 && roleFiles[encoding] <= { identity: 9216, gzip: 4096, br: 3584 }[encoding]);
      // Only the separately loaded diagnostic screens can spend this allowance.
      assert.ok(diagnostics[encoding] <= { identity: 9216, gzip: 5120, br: 4608 }[encoding], 'Diagnostics ' + encoding);
      assert.ok(roundTwo[encoding]>0&&roundTwo[encoding]<={identity:20480,gzip:9216,br:8192}[encoding],'Operations '+encoding);
      const existing = totals[encoding] - roleFiles[encoding] - diagnostics[encoding]-roundTwo[encoding];
      assert.ok(
        existing <= limit + eventEditor[encoding] + operations[encoding],
        `Panel ${encoding}: ${existing} bytes exceeds ${limit + eventEditor[encoding] + operations[encoding]}`
      );
    }
  }
);

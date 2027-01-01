import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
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

    const manifest = JSON.parse(readFileSync(new URL('.vite/manifest.json', root), 'utf8'));
    const sizes = new Map();
    const encodings = ['identity', 'gzip', 'br'];
    function listFiles(directory = '') {
      return readdirSync(new URL(directory || '.', root), { withFileTypes: true }).flatMap(entry => {
        const path = directory + entry.name;
        if (path === '.vite' || path === 'licenses') return [];
        return entry.isDirectory() ? listFiles(path + '/') : [path];
      });
    }
    const files = listFiles();
    for (const file of files) {
      const bytes = {};
      sizes.set(file, bytes);
      const original = readFileSync(new URL(file, root));
      const path = file === 'index.html' ? '/' : '/' + file;
      for (const encoding of encodings) {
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
        bytes[encoding] = response.data.length;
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

    // Follow static dependencies once per cold navigation. Include the parent
    // screen for nested editors, but never charge the entry chunk twice.
    function collect(key, visited = new Set()) {
      const chunk = manifest[key];
      assert.ok(chunk, 'Missing Vite entry ' + key);
      if (visited.has(chunk.file)) return visited;
      visited.add(chunk.file);
      for (const asset of [...(chunk.css ?? []), ...(chunk.assets ?? [])]) visited.add(asset);
      for (const dependency of chunk.imports ?? []) collect(dependency, visited);
      return visited;
    }
    const initial = collect('index.html', new Set(['index.html', 'assets/console-bot.svg', 'assets/lemon.svg']));
    function budget(name, assets, limits) {
      const measured = encodings.map((encoding, i) => {
        let bytes = 0;
        for (const asset of assets) {
          assert.ok(sizes.has(asset), 'Missing ' + asset);
          bytes += sizes.get(asset)[encoding];
        }
        assert.ok(bytes > 0 && bytes <= limits[i], name + ' ' + encoding + ': ' + bytes + ' bytes, budget ' + limits[i]);
        return bytes;
      });
      t.diagnostic(name + ' (raw/gzip/br): ' + measured.join('/'));
    }
    // Existing entry limits, including the original event editor and operations allowances.
    budget('Initial', initial, [134137, 46620, 42131]);
    // Incremental transfer in bytes (identity, gzip, Brotli) after the initial panel.
    const routes = {
      administration: [24576, 11264, 10240],
      ConfigTransfer: [31744, 14336, 12288],
      Market: [24576, 11264, 10240],
      PluginTable: [13312, 6144, 5120],
      Roles: [9216, 4096, 3584],
      RoleGrants: [12288, 5632, 5120],
      Operations: [20480, 9216, 8192],
      Commands: [30720, 14336, 12288],
      Updates: [26624, 12288, 11264],
      Logs: [5120, 2816, 2560],
      Traces: [4608, 2560, 2304],
      Offline: [5120, 2816, 2560],
      Connections: [5120, 2816, 2560],
      AppPanel: [1024, 768, 640],
      PasswordDialog: [2048, 1152, 1024],
      'command-dialog': [3072, 1536, 1408]
    };
    const found = new Map();
    function checkRoutes(parent, inherited) {
      for (const key of new Set(manifest[parent].dynamicImports ?? [])) {
        const name = manifest[key].file.replace(/^assets\//, '').replace(/\.js$/, '');
        assert.ok(Object.hasOwn(routes, name), 'Missing lazy budget for ' + name);
        const files = collect(key, new Set(inherited));
        assert.ok(!initial.has(manifest[key].file), name + ' must stay lazy');
        budget(
          name,
          [...files].filter(file => !initial.has(file)),
          routes[name]
        );
        found.set(name, files);
        checkRoutes(key, files);
      }
    }
    checkRoutes('index.html', initial);
    assert.deepEqual(new Set(found.keys()), new Set(Object.keys(routes)));
    // The expanded performance page mounts both widgets on its first render.
    const performance = new Set([...found.get('PluginTable'), ...found.get('Connections')]);
    budget(
      'Performance',
      [...performance].filter(file => !initial.has(file)),
      [17408, 8192, 7168]
    );
    // Count every web resource once, including unreferenced assets. Licenses and the build manifest are not browser downloads.
    budget('All assets', files, [240 * 1024, 90 * 1024, 77 * 1024]);
  }
);

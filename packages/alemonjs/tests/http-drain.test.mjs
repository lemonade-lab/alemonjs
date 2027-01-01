import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { get, Server } from 'node:http';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ipcModes = ['client', 'platform', 'define-platform'];

if (process.argv[2] === 'serve') {
  if (process.argv[3].startsWith('client')) await import('../lib/client.js');
  if (process.argv[3] === 'platform') await import('../lib/platform-bootstrap.js');
  if (process.argv[3] === 'define-platform') {
    const { definePlatform } = await import('../lib/platform/define-platform.js');
    definePlatform({ main: () => {} });
  }
  if (ipcModes.includes(process.argv[3])) process.exitCode = 7;
  const { createServer } = await import('../lib/application/runtime/http-server.js');
  const { default: router } = await import('../lib/application/runtime/http/routers/router.js');
  // Restrict this test's ephemeral listener to the loopback interface.
  const listen = Server.prototype.listen;
  Server.prototype.listen = function (port, ready) {
    return listen.call(this, port, '127.0.0.1', () => {
      ready();
      process.send(this.address().port);
    });
  };
  router.routes = () => ctx => {
    const stream = new PassThrough();
    ctx.body = stream;
    stream.write('first');
    process.on('message', message => {
      if (message === 'finish') stream.end('last');
    });
  };
  createServer(0, () => {});
} else {
  for (const mode of ['finish', 'timeout', 'legacy', 'client-signal', ...ipcModes]) {
    const ipc = ipcModes.includes(mode);

    test('HTTP signal shutdown ' + mode, { timeout: 15000, skip: !ipc && process.platform === 'win32' }, async t => {
      const env = { ...process.env, LOG_FILE: 'false', LOG_LEVEL: 'off' };
      if (mode === 'legacy') Reflect.deleteProperty(env, 'ALEMON_HTTP_DRAIN_MS');
      else env.ALEMON_HTTP_DRAIN_MS = mode === 'timeout' ? '250' : '5000';
      const child = fork(fileURLToPath(import.meta.url), ['serve', mode], { env, execArgv: [] });
      const exit = once(child, 'exit');
      t.after(async () => {
        if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
        await exit;
      });
      if (ipc || mode === 'client-signal') {
        const [ready] = await once(child, 'message');
        assert.equal((typeof ready === 'string' ? JSON.parse(ready) : ready).type, 'ready');
      }
      const [port] = await Promise.race([
        once(child, 'message'),
        exit.then(() => {
          throw Error('child exited before listen');
        })
      ]);
      const request = get('http://127.0.0.1:' + port + '/', { agent: false });
      const [response] = await once(request, 'response');
      const [first] = await once(response, 'data');
      assert.equal(first.toString(), 'first');
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('error', () => {});
      const closed = new Promise(resolve => response.once('close', resolve));
      const start = Date.now();
      if (ipc) child.send({ type: 'stop' });
      else child.kill('SIGTERM');
      const finish = ipc || mode === 'finish' || mode === 'client-signal';
      if (finish) {
        await new Promise(resolve => setTimeout(resolve, 150));
        assert.equal(child.exitCode, null);
        child.send('finish');
      }
      await closed;
      const [code, signal] = await exit;
      assert.equal(signal, null);
      assert.equal(code, ipc ? 7 : 0);
      assert.equal(response.complete, finish);
      assert.equal(Buffer.concat(chunks).toString(), finish ? 'last' : '');
      if (mode === 'timeout') assert.ok(Date.now() - start >= 200);
    });
  }
}

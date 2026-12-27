// Run after building alemonjs, onebot and milky. Only the platform's remote peer is simulated.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { WebSocketServer } from 'ws';
import Koa from 'koa';

const role = process.argv[2];
if (role === 'core') {
  const { consoleSession } = await import('./console-session.mjs');
  const { default: router } = await import('../lib/application/runtime/http/routers/router.js');
  const { cbpClient } = await import('../lib/application/runtime/cbp/connects/client.js');
  const { ChildrenApp, Router } = await import('alemonjs');
  for (const name of ['first', 'second']) {
    const app = new ChildrenApp(name);
    const routes = Router.create({ events: ['member.add'] });
    routes.res({}, () => (event, next) => {
      process.send({ handler: name });
      next();
    });
    app.register({ responseRouter: routes.define });
    app.on();
  }
  cbpClient('');
  const server = new Koa().use(router.routes()).listen(0, '127.0.0.1');
  await once(server, 'listening');
  process.send({ port: server.address().port, token: await consoleSession() });
} else if (role === 'milky' || role === 'onebot') {
  global.__platform_bootstrap_loaded = true;
  const adapter = await import('../../' + role + '/lib/index.js');
  adapter.default();
} else {
  const { test } = await import('node:test');
  for (const platform of ['onebot', 'milky'])
    test(platform + ' membership replies and plugin propagation', { timeout: 20000 }, async t => {
      const dir = mkdtempSync(join(tmpdir(), 'console-member-'));
      const file = join(dir, 'bot.yaml');
      const sent = [],
        calls = [];
      let socket,
        session,
        ready = false;
      const http = createServer(async (req, res) => {
        let body = '';
        for await (const chunk of req) body += chunk;
        if (req.url.endsWith('/send_group_message')) sent.push(JSON.parse(body));
        if (req.url.endsWith('/get_login_info')) ready = true;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { uin: 9001, nickname: 'fixture', message_seq: 1 } }));
      });
      const ws = new WebSocketServer({ server: http });
      ws.on('connection', client => {
        socket = client;
        if (platform === 'onebot') {
          client.send(JSON.stringify({ post_type: 'meta_event', meta_event_type: 'lifecycle', self_id: 9001 }));
          ready = true;
          client.on('message', bytes => {
            const { action, echo, params } = JSON.parse(bytes);
            if (action === 'send_group_msg') sent.push(params);
            client.send(JSON.stringify({ status: 'ok', retcode: 0, echo, data: { message_id: 1 } }));
          });
        }
      });
      http.listen(0, '127.0.0.1');
      await once(http, 'listening');
      const port = http.address().port;
      writeFileSync(
        file,
        JSON.stringify({
          apps: [],
          processor: { repeated_user_time: 0 },
          onebot: { version: 11, url: 'ws://127.0.0.1:' + port },
          milky: { connection: 'ws', host: '127.0.0.1', port }
        })
      );
      const spawn = mode =>
        fork(new URL(import.meta.url), [mode], { cwd: dir, env: { ...process.env, CFG_PATH: file, __ALEMON_IPC: '1', __ALEMON_DIRECT_SOCK: '' } });
      const core = spawn('core'),
        adapter = spawn(platform);
      t.after(async () => {
        for (const child of [core, adapter]) {
          if (child.exitCode === null && child.signalCode === null) {
            const closed = once(child, 'exit');
            child.kill('SIGKILL');
            await closed;
          }
        }
        socket?.terminate();
        ws.close();
        http.close();
        rmSync(dir, { recursive: true, force: true });
      });
      core.on('message', m => {
        if (m.port) session = m;
        if (m.handler) calls.push(m.handler);
        if (m.type === 'ipc:data') adapter.send(m);
      });
      adapter.on('message', m => {
        if (m.type === 'ipc:data') core.send(m);
      });
      async function until(predicate, label) {
        for (let n = 0; n < 200; n++) {
          if (await predicate()) return;
          await wait(20);
        }
        assert.fail('Timed out: ' + label);
      }
      await until(() => session && ready && socket, 'startup');
      let revision = '';
      async function api(path, input) {
        const r = await fetch('http://127.0.0.1:' + session.port + '/api/console/' + path, {
          method: input ? 'POST' : 'GET',
          headers: { Authorization: 'Bearer ' + session.token, 'X-Console-Revision': revision, 'Content-Type': 'application/json' },
          body: JSON.stringify(input)
        });
        const result = await r.json();
        assert.equal(r.status, 200, result.message);
        if (result.data.revision) revision = result.data.revision;
        return result.data;
      }
      await api('state');
      await api('traces', { action: 'start' });
      async function finished(count, reason) {
        await until(async () => {
          const { traces } = await api('traces', {});
          return traces.length === count && traces[0].reason === reason;
        }, 'event ' + count + ' ending with ' + reason);
      }
      const emit = user_id =>
        socket.send(
          JSON.stringify(
            platform === 'onebot'
              ? { self_id: 9001, group_id: 321, user_id, post_type: 'notice', notice_type: 'group_increase' }
              : { self_id: 9001, event_type: 'group_member_increase', time: 1000, data: { group_id: 321, user_id, time: 1000 } }
          )
        );
      const rule = { event: 'member.add', enabled: true, forward: false, blocks: [{ type: 'text', text: '欢迎 {{user.id}}' }] };
      await api('event-reply', rule);
      emit(777);
      await finished(1, 'consumed');
      assert.equal(sent.length, 1);
      assert.deepEqual(calls, []);
      assert.equal(String(sent[0].group_id), '321');
      assert.equal(sent[0].message[0].data.text, '欢迎 777');
      await api('event-reply', { ...rule, forward: true });
      emit(778);
      await finished(2, 'completed');
      assert.deepEqual(calls, ['first', 'second']);
      assert.equal(sent[1].message[0].data.text, '欢迎 778');
      await api('event-reply', { ...rule, blocks: [] });
      emit(779);
      await finished(3, 'consumed');
      assert.deepEqual(calls, ['first', 'second']);
      assert.equal(sent.length, 2);
      await api('event-reply', { ...rule, enabled: false });
      emit(780);
      await finished(4, 'completed');
      assert.deepEqual(calls, ['first', 'second', 'first', 'second']);
      assert.equal(sent.length, 2);
    });
}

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

const role = process.argv[2];
if (role === 'core') {
  const { composeBubbles } = await import('alemonjs/panel');
  const { useMessage } = await import('alemonjs');
  let rule;
  const { ChildrenApp, Router, defineMiddleware } = await import('alemonjs');
  const replies = new ChildrenApp('replies');
  replies.register({
    middlewareRouter: defineMiddleware([
      {
        selects: ['member.add'],
        handler: async () => async (event, next) => {
          if (!rule?.enabled || rule.event !== event.name) return next();
          const { forward, blocks } = rule;
          const messages = await composeBubbles(blocks, { 'user.id': event.UserId }, { platform: event.Platform, userId: event.UserId });
          for (const { format } of messages) await useMessage(event)[0].send({ format });
          if (forward) return next();
        }
      }
    ])
  });
  replies.on();
  const { cbpClient } = await import('../lib/application/runtime/cbp/connects/client.js');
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
  process.on('message', message => {
    if (message.type === 'fixture:rule') {
      rule = message.rule;
      process.send({ saved: true });
    }
  });
  process.send({ ready: true });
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
        if (m.ready) session = m;
        if (m.handler) calls.push(m.handler);
        if (m.type === 'ipc:data') adapter.send(m);
      });
      let incoming = 0;
      adapter.on('message', m => {
        if (m.type === 'ipc:data' && JSON.stringify(m).includes('member.add')) incoming++;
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
      async function setRule(rule) {
        const saved = new Promise(resolve => {
          function onSaved(message) {
            if (!message.saved) return;
            core.off('message', onSaved);
            resolve();
          }
          core.on('message', onSaved);
        });
        core.send({ type: 'fixture:rule', rule });
        await saved;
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
      await setRule(rule);
      emit(777);
      await until(() => sent.length === 1, 'welcome');
      assert.equal(sent.length, 1);
      assert.deepEqual(calls, []);
      assert.equal(String(sent[0].group_id), '321');
      assert.equal(sent[0].message[0].data.text, '欢迎 777');
      await setRule({ ...rule, forward: true, blocks: [...rule.blocks, { type: 'text', text: '请看群公告', newBubble: true }] });
      emit(778);
      await until(() => calls.length === 2, 'forward');
      assert.deepEqual(calls, ['first', 'second']);
      assert.equal(sent[1].message[0].data.text, '欢迎 778');
      assert.equal(sent[2].message[0].data.text, '请看群公告');
      await setRule({ ...rule, blocks: [] });
      emit(779);
      await until(() => incoming === 3, 'silent member event');
      await wait(100);
      assert.deepEqual(calls, ['first', 'second']);
      assert.equal(sent.length, 3);
      await setRule({ ...rule, enabled: false });
      emit(780);
      await until(() => calls.length === 4, 'disabled');
      assert.deepEqual(calls, ['first', 'second', 'first', 'second']);
      assert.equal(sent.length, 3);
      const canvas = {
        width: 320,
        height: 200,
        background: '#ffffff',
        layers: [{ type: 'text', x: 0, y: 0, width: 300, height: 180, text: '{{user.id}}', size: 24, bold: false, align: 'left', color: '#111111' }]
      };
      const items = [
        { kind: 'text', text: '欢迎 {{user.id}}' },
        { kind: 'image', canvas },
        { kind: 'text', text: '请看群公告' }
      ];
      await setRule({ ...rule, blocks: [{ type: 'markdown', items }] });
      emit(781);
      await until(() => sent.length >= 4, 'ordered Markdown image');
      const message = sent[3].message;
      assert.deepEqual(
        message.map(segment => segment.type),
        ['text', 'image', 'text']
      );
      assert.equal(message[0].data.text, '欢迎 781');
      const picture = message[1].data.file ?? message[1].data.uri;
      assert.ok(picture.startsWith('base64://'));
      assert.equal(Buffer.from(picture.slice(9), 'base64').subarray(1, 4).toString(), 'PNG');
      assert.equal(message[2].data.text, '请看群公告');
      assert.equal(sent.length, 4);
      assert.equal(calls.length, 4);
    });
}

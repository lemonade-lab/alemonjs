import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = mkdtempSync(join(tmpdir(), 'qq-c2c-'));
const cwd = process.cwd();
process.chdir(dir);
process.env.CFG_PATH = join(dir, 'config.yaml');
const { Format, useMessage, getConfig, onProcessor, shutdownLogger } = await import('alemonjs');
const { setDirectSend } = await import('../../alemonjs/lib/application/runtime/cbp/processor/transport.js');
const { actionRequestResolves, actionRequestTimeouts } = await import('../../alemonjs/lib/application/runtime/cbp/processor/request-registry.js');
const { QQBotClient } = await import('../lib/sdk/client.webhook.js');
const { register } = await import('../lib/register.js');
const { C2C_MESSAGE_CREATE, GROUP_AT_MESSAGE_CREATE } = await import('../lib/sends.js');
const { createMarkdownText } = await import('../lib/format.js');

const requests = [];
const images = [];
const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url.split('?')[0] === '/v2/media-images') {
    res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
    return res.end(JSON.stringify({ images, total: images.length }));
  }
  let json = '';
  for await (const chunk of req) json += chunk;
  const body = JSON.parse(json);
  requests.push({ path: req.url, body });
  const reject = req.url.startsWith('/v2/users/') && /<qqbot-at-(user|everyone)/i.test(json);
  res.writeHead(reject ? 400 : 200, { 'content-type': 'application/json', connection: 'close' });
  res.end(JSON.stringify(reject ? { code: 4000, message: 'C2C消息不支持qqbot-at-user' } : { id: 'sent', file_info: 'uploaded' }));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  getConfig().saveValue({ processor: { repeated_user_time: 0 } });
  const client = new QQBotClient({ app_id: 'test' });
  const request = client.groupService.bind(client);
  client.groupService = options => request({ ...options, proxy: false, baseURL: 'http://127.0.0.1:' + server.address().port });
  // 旧请求对照，确认模拟端确实拒绝私聊原生提及。
  await assert.rejects(
    client.usersOpenMessages('sender', {
      msg_type: 2,
      markdown: { content: '<qqbot-at-user id="sender" />帮助' }
    }),
    error => error.code === 4000 && error.message === 'C2C消息不支持qqbot-at-user'
  );
  requests.length = 0;
  const handlers = new Map();
  client.on = (name, handler) => handlers.set(name, handler);
  const adapter = register(client, { botId: 'test', mediaDirectory: dir, cbp: { send: event => onProcessor(event.name, event), onactions() {}, onapis() {} } });
  const reply = Promise.withResolvers();
  setDirectSend(envelope => {
    queueMicrotask(() =>
      adapter
        .onAction({ action: envelope.payload.action, payload: envelope.payload.input }, results => {
          clearTimeout(actionRequestTimeouts.get(envelope.id));
          actionRequestTimeouts.delete(envelope.id);
          actionRequestResolves.get(envelope.id)?.(results);
          actionRequestResolves.delete(envelope.id);
          if (envelope.payload.action === 'message.send') reply.resolve(results);
        })
        .catch(reply.reject)
    );
    return true;
  });
  const url = 'https://example.org/menu.png';
  // Exercise the current plugin event path with the same private help response.
  global.alemonjsCore.storeChildrenApp['qq-c2c-test'] = {
    name: 'qq-c2c-test',
    cycle: {
      async onEventStart({ event }) {
        if (event.MessageText !== '/帮助') return;
        const markdown = Format.createMarkdown().addMention(event.UserId).addImage(url, { width: 300, height: 100 }).addText('请选择');
        const buttons = Format.createButtonGroup().addRow()
          .addButton('签到', '/签到', { type: 'command' })
          .addButton('菜单', '/菜单', { type: 'command' });
        await useMessage(event)[0].send({ format: Format.create().addMarkdown(markdown).addButtonGroup(buttons), replyId: event.MessageId });
      }
    }
  };
  const timer = setTimeout(() => reply.reject(new Error('No command receipt')), 3000);
  await handlers.get('C2C_MESSAGE_CREATE')({ id: 'inbound', author: { user_openid: 'sender', username: '小柠檬' }, content: '/帮助' });
  const [receipt] = await reply.promise.finally(() => clearTimeout(timer));
  assert.equal(receipt.code, 2000);
  assert.equal(receipt.data.id, 'sent');
  assert.equal(requests.length, 1);
  const { path, body } = requests[0];
  assert.equal(path, '/v2/users/sender/messages');
  assert.equal(body.msg_id, 'inbound');
  assert.equal(body.msg_type, 2);
  assert.match(body.markdown.content, /@小柠檬.*#300px #100px.*menu\.png.*请选择/s);
  assert.deepEqual(
    body.keyboard.content.rows[0].buttons.map(b => b.action.data),
    ['/签到', '/菜单']
  );

  const event = { UserId: 'sender', UserName: '小柠檬' };
  const target = { scope: 'c2c', targetId: 'sender' };
  const [message] = useMessage({ ...event, Target: target, BotId: 'test', Platform: 'qq-bot' });
  const material = {
    kind: 'media-resource',
    type: 'image',
    usage: 'markdown',
    id: 'picture',
    reference: 'qqbot-media://image/v1/c2c',
    owner: { platform: 'qq-bot', botId: 'test' }
  };
  const resourceBubble = Format.create()
    .addMention('sender')
    .addImage(material)
    .addButtonGroup(Format.createButtonGroup().addRow().addButton('帮助', '/帮助', { type: 'command' }));
  const before = requests.length;
  const [missing] = await message.send({ format: resourceBubble, replyId: 'private-inbound' });
  assert.equal(missing.media.reason, 'MEDIA_EXPIRED');
  assert.equal(requests.length, before);
  images.push({ image_id: material.id, url: material.reference });
  const [converted] = await message.send({ format: resourceBubble, replyId: 'private-inbound' });
  assert.equal(converted.code, 2000);
  assert.equal(converted.delivery.actual, 'markdown');
  assert.equal(requests.length, before + 1);
  const posted = requests.at(-1);
  assert.equal(posted.path, '/v2/users/sender/messages');
  assert.equal(posted.body.msg_id, 'private-inbound');
  assert.equal(posted.body.msg_type, 2);
  assert.equal(posted.body.keyboard.content.rows[0].buttons[0].action.data, '/帮助');
  assert(posted.body.markdown.content.includes('@小柠檬'));
  assert(posted.body.markdown.content.includes(material.reference));
  assert.equal(posted.body.markdown.force_verify_image_resource, true);
  const content = { markdown: { content: '<qqbot-at-user id="sender" />帮助' } };
  await adapter.onAction({ action: 'message.send', payload: { target, event, params: { content } } }, results => {
    assert.equal(results[0].code, 2000);
  });
  assert.equal(requests.at(-1).body.markdown.content, '@小柠檬帮助');
  assert.equal(content.markdown.content, '<qqbot-at-user id="sender" />帮助');
  const md = Format.createMarkdown().addMention('other').addMention('everyone').addText('通知');
  assert.equal(createMarkdownText(md.value.value, 'c2c').trim(), '@other通知');
  const mixed = Format.create().addMention('sender').addMarkdown(Format.createMarkdown().addBlockquote(md)).value;
  const send = async (value, recipient = event) => {
    const [result] = await C2C_MESSAGE_CREATE(client, recipient, value);
    assert.equal(result.code, 2000);
    return requests.at(-1).body;
  };
  assert.match((await send(mixed)).markdown.content, /@小柠檬.*@other通知/s);
  await GROUP_AT_MESSAGE_CREATE(client, { ChannelId: 'group' }, mixed);
  assert.match(requests.at(-1).body.markdown.content, /<qqbot-at-user id="sender".*<qqbot-at-user id="other".*<qqbot-at-everyone/s);
  assert.equal((await send(Format.create().addMention('sender').addText('你好').value, { UserId: 'sender' })).content, '@你你好');
  assert.equal(
    (await send(Format.create().addMarkdownOriginal('<qqbot-at-user id="sender" />收到<qqbot-at-everyone />').value)).markdown.content.trim(),
    '@小柠檬收到'
  );
  const count = requests.length;
  await C2C_MESSAGE_CREATE(client, event, Format.create().addMarkdown(Format.createMarkdown().addMention('everyone')).value);
  assert.equal(requests.length, count);
  const media = await send(Format.create().addMarkdown(md).addImage('base64://eA==').value);
  assert.equal(media.msg_type, 7);
  assert.equal(media.content.trim(), '@other通知');
  getConfig().saveValue({ 'qq-bot': { markdownToText: true } });
  assert.match((await send(mixed)).content, /@小柠檬.*@other通知/s);
  console.log('QQ C2C mentions integration passed');
} finally {
  delete global.alemonjsCore.storeChildrenApp['qq-c2c-test'];
  setDirectSend(null);
  await new Promise(resolve => server.close(resolve));
  await shutdownLogger();
  process.chdir(cwd);
  rmSync(dir, { recursive: true, force: true });
}
process.exit(0);

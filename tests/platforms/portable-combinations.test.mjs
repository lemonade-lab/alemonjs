import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { Format, Media, useMessage, ResultCode } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';

const names = ['icqq', 'matrix', 'mattermost', 'wechat-kf', 'wechat-official', 'dingtalk', 'heybox', 'irc', 'twitch', 'zulip'];
const url = 'https://example.org/photo.png';
const group = {
  type: 'BT.group',
  value: [
    {
      type: 'BT.row',
      value: [
        { type: 'Button', value: '帮助', options: { type: 'command', data: '/help' } },
        { type: 'Button', value: '回调', options: { type: 'call', data: 'secret' } },
        { type: 'Button', value: '文档', options: { type: 'link', data: 'https://example.org/docs' } }
      ]
    }
  ]
};
const select = { type: 'Select', value: [{ label: '选项', value: 'secret', description: '说明' }] };
const embed = { type: 'Embed', value: { title: '卡片', fields: [{ name: '价格', value: '12' }] } };
const parts = [
  { type: 'Text', value: '正文' },
  { type: 'MarkdownOriginal', value: '**粗体**' },
  Format.createMarkdown().addImage(url).value,
  ...['Image', 'ImageURL', 'Video', 'Audio', 'Attachment'].map(type => ({ type, value: url })),
  group,
  { ...group, type: 'ButtonGroup' },
  select,
  embed
];
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/aWQAAAAASUVORK5CYII=';
const ok = data => [{ code: ResultCode.Ok, message: 'OK', data }];
const context = config => ({ config, ready() {}, state() {}, emit() {} });
async function fixture(name, t, log) {
  const { createDriver } = await import('../../packages/' + name + '/src/driver.ts');
  const image = data => {
    assert.deepEqual(data, Buffer.from(png, 'base64'));
    log.push('native-image');
    return 'img';
  };
  const send = value => log.push(value);
  if (name === 'matrix')
    return createDriver(context({ base_url: 'https://example.org', user_id: '@bot:example.org', access_token: 't' }), {
      createClient: () =>
        Object.assign(new EventEmitter(), {
          isRoomEncrypted: () => false,
          async uploadContent(data) {
            image(data);
            return { content_uri: 'mxc://room/1' };
          },
          async sendMessage(room, p) {
            send(p.url ?? p.body);
            return { event_id: 'id' };
          }
        })
    });
  if (name === 'icqq')
    return createDriver(context({ uin: '123' }), {
      segment: { image },
      createClient: () =>
        Object.assign(new EventEmitter(), {
          async sendGroupMsg(id, f) {
            send(f.join(''));
            return { message_id: 'm' };
          }
        })
    });
  if (name === 'mattermost')
    return createDriver(context({ base_url: 'https://example.org', token: 't' }), {
      Client4: class {
        setUrl() {}
        setToken() {}
        async uploadFile(form) {
          image(Buffer.from(await form.get('files').arrayBuffer()));
          return { file_infos: [{ id: 'img' }] };
        }
        async createPost(p) {
          assert.deepEqual(p.file_ids, ['img']);
          send(p.message);
          return { id: 'm' };
        }
      },
      WebSocketClient: class {
        setEventCallback() {}
        setCloseCallback() {}
      }
    });
  if (name === 'wechat-official')
    return createDriver(context({ app_id: 'a', app_secret: 's', token: 't' }), {
      wechat: () => () => {},
      WechatAPI: class {
        uploadMedia(path, type, cb) {
          image(readFileSync(path));
          cb(null, { media_id: 'img' });
        }
        sendImage(id, key, cb) {
          send(key);
          cb(null, { errcode: 0 });
        }
        sendText(id, msg, cb) {
          send(msg);
          cb(null, { errcode: 0 });
        }
      }
    });
  if (name === 'irc')
    return createDriver(context({ host: 'irc.example', nick: 'bot' }), {
      Client: class extends EventEmitter {
        connection = { connected: true };
        say(id, msg) {
          assert.doesNotMatch(msg, /[\r\n]/);
          send(msg);
        }
      }
    });
  if (name === 'twitch')
    return createDriver(context({ client_id: 'a', access_token: 't', user_id: '1', channels: ['bot'] }), {
      StaticAuthProvider: class {},
      ChatClient: class {
        onConnect() {}
        onDisconnect() {}
        onMessage() {}
        onMessageRemove() {}
      },
      ApiClient: class {
        whispers = { sendWhisper: async (from, to, msg) => send(msg) };
      }
    });
  if (name === 'zulip')
    return createDriver(context({ realm: 'https://example.org', email: 'bot@example.org', api_key: 't' }), async () => ({
      messages: {
        send: async p => {
          send(p.content);
          return { result: 'success', id: 1 };
        }
      }
    }));
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const path = new URL(input).pathname;
    if (path.endsWith('/accessToken')) return Response.json({ accessToken: 'a', expireIn: 7200 });
    if (path.endsWith('/gettoken')) return Response.json({ access_token: 't', expires_in: 7200 });
    if (path.endsWith('/media/upload')) {
      image(Buffer.from(await init.body.get('media').arrayBuffer()));
      return Response.json({ media_id: 'img' });
    }
    const p = JSON.parse(init.body);
    if (name === 'wechat-kf') {
      send(p.text?.content ?? p.image.media_id);
      return Response.json({ errcode: 0, msgid: 'm' });
    }
    if (name === 'heybox') {
      send(p.msg);
      return Response.json({ status: 'ok', result: { msg_id: 'm' } });
    }
    assert.equal(p.msgKey, 'sampleMarkdown');
    send(JSON.parse(p.msgParam).text);
    return Response.json({ processQueryKey: 'm' });
  });
  if (name === 'wechat-kf') return createDriver(context({ corp_id: 'a', secret: 's', token: 't', encoding_aes_key: 'a'.repeat(43), open_kfid: 'kf' }));
  if (name === 'heybox') return createDriver(context({ token: 't' }));
  return createDriver(context({ client_id: 'c', client_secret: 's', robot_code: 'b' }), {
    DWClient: class {
      registerCallbackListener() {}
    }
  });
}

for (const [index, name] of names.entries()) {
  test(name + ' ordered pairs and legacy send surface', async () => {
    const { sendActions } = await import('../../packages/' + name + '/src/utils.ts');
    const actions = sendActions((_, format) => format);
    const send = format => actions['message.send.user']({ UserId: '123', params: { format } });
    for (const a of parts)
      for (const b of parts) {
        const nodes = send([a, b]);
        assert.deepEqual(nodes, send(nodes));
        assert.doesNotMatch(JSON.stringify(nodes), /secret|BT\.group|ButtonGroup|MD\.image/);
        const sequence = nodes =>
          nodes
            .map(n => n.value)
            .join('')
            .replace(/\s/g, '');
        assert.equal(sequence(nodes), sequence(send([a])) + sequence(send([b])));
      }
    assert.deepEqual(send([parts[0]]), [parts[0]]);
    assert.throws(() => send([parts[0], { type: 'Image', value: '', media: { kind: 'media-resource' } }]), /素材/);
    if (index >= 5)
      for (const value of ['file:///tmp/hidden', 'base64://abcd', 'https://user:pw@example.org/x', 'qqbot-media://secret'])
        assert.throws(() => send([group, { type: 'Image', value }]), /HTTP/);
  });
  test(name + ' framework inspect, strict and automatic driver delivery', async t => {
    const log = [];
    const driver = await fixture(name, t, log);
    const app = createTestApp();
    t.after(() => app.dispose());
    const native = index < 5;
    const input = [parts[0], Format.createMarkdown().addImage(Media.image(native ? { data: png } : { url })).value, group, select, embed];
    const original = structuredClone(input);
    const channel = index < 3;
    let submits = 0;
    app.actions.on('media.resource.capabilities', () => ok(driver.actions['media.resource.capabilities']()));
    app.actions.on('message.send', async request => {
      submits++;
      return ok(await driver.actions[channel ? 'message.send.channel' : 'message.send.user']({ ...request.payload, ChannelId: '456', UserId: '123' }));
    });
    await app.runHandler(
      async e => {
        const [message] = useMessage(e);
        const plan = await message.inspect(input);
        assert.equal(plan.supported, true);
        assert.equal(plan.plan.degraded, true);
        assert.equal((await message.inspect(input, { strategy: 'strict' })).supported, false);
        const [blocked] = await message.send({ format: input, strategy: 'strict' });
        assert.equal(blocked.code, ResultCode.Fail);
        assert.equal(submits, 0);
        assert.deepEqual(log, []);
        const [sent] = await message.send(input);
        assert.equal(sent.code, ResultCode.Ok);
      },
      channel
        ? app.events.groupMessage({ platform: name, botId: 'bot', groupId: '456' })
        : app.events.privateMessage({ platform: name, botId: 'bot', userId: '123' })
    );
    assert.equal(submits, 1);
    const body = log.join(' ');
    assert.match(body, /正文/);
    assert.match(body, /帮助 \/help.*回调.*文档 https:\/\/example.org\/docs/s);
    assert.match(body, /选项.*说明.*卡片.*价格.*12/s);
    assert.doesNotMatch(body, /secret|base64:|file:/);
    assert.equal(log.filter(v => v === 'native-image').length, native ? 1 : 0);
    if (!native) assert.ok(body.includes(url));
    if (name === 'dingtalk') assert.ok(body.includes('![图片](' + url + ')'));
    assert.deepEqual(input, original);
    if (['wechat-official', 'wechat-kf', 'matrix'].includes(name)) assert.equal(log.length, 4);
    if (!native) assert.equal(log.length, 1);
  });
}

test('Matrix local HTTP media, legacy file path, partial failure never replays a sent prefix', async t => {
  const { createServer } = await import('node:http');
  const { once } = await import('node:events');
  const { fileURLToPath } = await import('node:url');
  const { createDriver } = await import('../../packages/matrix/src/driver.ts');
  const fixturePath = fileURLToPath(import.meta.url);
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    res.setHeader('Content-Type', 'image/png');
    res.end(Buffer.from(png, 'base64'));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const calls = [];
  const uploaded = [];
  const client = Object.assign(new EventEmitter(), {
    isRoomEncrypted: () => false,
    async uploadContent(data) {
      uploaded.push(data);
      return { content_uri: 'mxc://room/' + uploaded.length };
    },
    async sendMessage(id, p) {
      calls.push(p.msgtype);
      if (calls.length === 2) throw new Error('timeout');
      return { event_id: 'id' };
    }
  });
  const d = createDriver(context({ base_url: 'https://example.org', user_id: '@bot:example.org', access_token: 't' }), { createClient: () => client });
  const send = format => d.actions['message.send.channel']({ ChannelId: '!room:example.org', params: { format } });
  const photo = { type: 'ImageURL', value: 'http://127.0.0.1:' + server.address().port + '/image' };
  await assert.rejects(async () => send([photo, { ...group, value: [] }]), /native media/);
  assert.equal(hits, 0);
  await assert.rejects(send([parts[0], photo, group]), /timeout/);
  assert.equal(hits, 1);
  assert.deepEqual(calls, ['m.text', 'm.image']);
  assert.deepEqual(uploaded[0], Buffer.from(png, 'base64'));
  await send([{ type: 'ImageFile', value: fixturePath }, group]);
  assert.deepEqual(uploaded[1], readFileSync(fixturePath));
  assert.deepEqual(calls.slice(2), ['m.image', 'm.text']);
});

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, existsSync } from 'node:fs';
import { Format, MessageDirect, Media, ResultCode, useMessage, useMedia, getConfig, shutdownLogger } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
after(() => {
  getConfig().dispose();
  return shutdownLogger();
});
const url = 'https://example.org/image.png';
const keys = () => Format.createButtonGroup().addButton('菜单', '/menu');
const mixed = () => Format.create().addImage(url).addButtonGroup(keys());
const ok = data => [{ code: ResultCode.Ok, message: 'ok', data }];
const denied = {
  code: ResultCode.Fail,
  message: 'unsupported',
  data: null,
  media: { stage: 'send', reason: 'MESSAGE_COMBINATION_UNSUPPORTED', rejectedBeforeDelivery: true, resources: [] }
};
const caps = {
  usages: { message: { available: true }, markdown: { available: true, compatibleWith: ['message'], externalUrl: true } },
  combinations: { markdown: { buttonGroup: true } }
};
function setup(t, capabilities, send) {
  const app = createTestApp();
  t.after(() => app.dispose());
  app.actions.on('media.resource.capabilities', () => ok(capabilities));
  app.actions.on('message.send', request => send(request.payload.params));
  return async (platform, task, botId = 'matrix-test', privateChat = false) => {
    const event = privateChat ? app.events.privateMessage({ platform, botId, userId: 'u' }) : app.events.groupMessage({ platform, botId, groupId: 'g' });
    const result = await app.runHandler(e => task(useMessage(e)[0], useMedia(e)[0]), event);
    if (result.errors.length) throw result.errors[0];
    return result.value;
  };
}

const placements = {
  inline: ['discord', 'telegram', 'bubble', 'teams', 'google-chat'],
  separate: ['slack', 'feishu', 'line', 'instagram', 'messenger', 'whatsapp'],
  text: [
    'onebot',
    'milky',
    'kook',
    'wechat',
    'wechat-clawbot',
    'douyin',
    'douyinbot',
    'wecom',
    'icqq',
    'matrix',
    'mattermost',
    'wechat-kf',
    'wechat-official',
    'dingtalk',
    'heybox',
    'irc',
    'twitch',
    'zulip'
  ],
  markdown: ['qq-bot']
};
test('every bundled platform has an inspectable image + button route and matching send', async t => {
  const root = new URL('../../', import.meta.url);
  const installed = readdirSync(root).filter(p => p !== 'alemonjs' && existsSync(new URL(p + '/package.json', root)));
  assert.deepEqual(Object.values(placements).flat().sort(), installed.sort());
  for (const [placement, names] of Object.entries(placements))
    for (const name of names) {
      const sent = [];
      const run = setup(t, name === 'qq-bot' ? caps : { usages: {} }, p => {
        sent.push(p);
        return ok({ id: '1' });
      });
      await run(name, async (message, media) => {
        const input = mixed();
        const original = structuredClone(input.value);
        const rules = (await media.capabilities()).data.combinations;
        for (const usage of ['message', 'markdown']) assert.equal((await media.gcPolicy({ usage })).remote, 'off', name);
        assert.equal(rules.buttonGroup.placement, placement, name);
        const plan = await message.inspect(input);
        assert.equal(plan.supported, true, name);
        assert.equal(plan.plan.degraded, placement === 'text', name);
        assert.equal((await message.inspect(input, { strategy: 'strict' })).supported, ['inline', 'separate'].includes(placement), name);
        assert.equal(sent.length, 0);
        const [receipt] = await message.send({ format: input, replyId: 'original' });
        assert.equal(receipt.code, ResultCode.Ok, name);
        assert.equal(sent.length, 1, name);
        assert.deepEqual(input.value, original);
        const nodes = sent[0].format;
        assert.equal(sent[0].replyId, 'original');
        assert.equal(
          nodes.some(n => n.type === 'BT.group'),
          placement !== 'text',
          name
        );
        if (placement === 'text') assert.match(JSON.stringify(nodes), /菜单.*\/menu/, name);
        if (placement === 'markdown') assert.equal(nodes[0].type, 'Markdown');
        assert(JSON.stringify(nodes).includes(url), name);
      });
    }
});

test('known album, callback, link, count and HTTPS restrictions never reach the transport', async t => {
  let count = 0;
  const run = setup(t, { usages: {} }, () => {
    count++;
    return ok({});
  });
  const many = n => {
    const b = Format.createButtonGroup();
    for (let i = 0; i < n; i++) b.addButton('按钮' + i, '/menu');
    return Format.create().addButtonGroup(b);
  };
  const link = Format.create().addButtonGroup(Format.createButtonGroup().addButton('link', 'https://user:secret@example.org', { type: 'link' }));
  for (const [name, input] of [
    ['telegram', mixed().addImage(url)],
    ['telegram', Format.create().addButtonGroup(Format.createButtonGroup().addButton('按钮', '字'.repeat(22)))],
    ['discord', Array(11).fill({ type: 'ImageURL', value: url })],
    ['line', many(5)],
    ['line', Array(6).fill({ type: 'Text', value: '1' })],
    ['whatsapp', many(4)],
    ['messenger', many(14)],
    ['instagram', many(14)],
    ['messenger', link],
    ['instagram', link],
    ['whatsapp', link],
    ...['teams', 'line', 'google-chat', 'instagram'].map(n => [n, Format.create().addImage(Media.image({ filePath: '/should-not-read' }))])
  ])
    await run(name, async message => {
      assert.equal((await message.inspect(input)).supported, false, name);
      assert.equal((await message.send({ format: input }))[0].media.stage, 'prepare', name);
    });
  assert.equal(count, 0);
  for (const name of ['instagram', 'messenger']) await run(name, async message => assert.equal((await message.inspect(many(13))).supported, true));
  for (const name of ['whatsapp', 'messenger'])
    await run(name, async message => assert.equal((await message.inspect(Format.create().addImage(Buffer.from('abc')))).supported, true));
});

test('unknown restriction learned only from one confirmed rejection, isolated and expiring', async t => {
  const calls = [];
  const run = setup(t, caps, p => {
    calls.push(p);
    return calls.length === 1 ? [denied] : ok({ id: 'id' });
  });
  const inspect = async message => (await message.inspect(mixed())).plan.actual;
  await run('custom', async message => {
    assert.equal(await inspect(message), 'message');
    const [result] = await message.send({ format: mixed(), replyId: 'r' });
    assert.equal(result.code, ResultCode.Ok);
    assert.deepEqual(
      calls.map(p => [p.format[0].type, p.replyId]),
      [
        ['Image', 'r'],
        ['Markdown', 'r']
      ]
    );
    assert.equal(await inspect(message), 'markdown');
    assert.equal((await message.inspect(Format.create().addText('hi').addButtonGroup(keys()))).plan.actual, 'message');
    await message.send(mixed().value);
    assert.equal(calls.length, 3);
    assert.equal(calls[2].format[0].type, 'Markdown');
  });
  assert.equal(await run('custom', inspect, 'other'), 'message');
  assert.equal(await run('custom', inspect, 'matrix-test', true), 'message');
  assert.equal(await run('other', inspect), 'message');
  const now = Date.now;
  try {
    Date.now = () => now() + 31 * 60 * 1000;
    assert.equal(await run('custom', inspect), 'message');
  } finally {
    Date.now = now;
  }
});

test('ambiguous, partial and strict failures cannot replay a message', async t => {
  let calls = 0;
  for (const [index, results] of [
    [{ ...denied, media: { ...denied.media, rejectedBeforeDelivery: false } }],
    [denied, ...ok({ id: 'partial' })],
    [denied],
    [{ ...denied, data: { id: 'already-delivered' } }]
  ].entries()) {
    const run = setup(t, caps, () => {
      calls++;
      return results;
    });
    await run('safety-' + index, async message => {
      await message.send({ format: mixed(), strategy: index === 2 ? 'strict' : 'auto' });
      assert.equal(calls, index + 1);
      assert.equal((await message.inspect(mixed())).plan.actual, index === 2 ? 'markdown' : 'message');
    });
  }
});

test('legacy direct destinations preserve IDs and use the active platform rules', async t => {
  const app = createTestApp();
  t.after(() => app.dispose());
  const actions = [];
  app.actions.on('media.resource.capabilities', () => ok({ usages: {} }));
  for (const kind of ['channel', 'user'])
    app.actions.on('message.send.' + kind, req => {
      actions.push(req.payload);
      return ok({ id: '1' });
    });
  await app.runHandler(async () => {
    const direct = MessageDirect.create();
    await direct.sendToChannel({ SpaceId: 'opaque-channel', BotId: 'bot', format: mixed(), replyId: 'previous' });
    await direct.sendToUser({ OpenID: 'opaque-user', BotId: 'bot', format: mixed().value });
  }, app.events.groupMessage({ platform: 'milky', botId: 'bot', groupId: 'g' }));
  assert.equal(actions.length, 2);
  assert.equal(actions[0].ChannelId, 'opaque-channel');
  assert.equal(actions[0].params.replyId, 'previous');
  assert.equal(actions[1].UserId, 'opaque-user');
  for (const action of actions)
    assert.deepEqual(
      action.params.format.map(n => n.type),
      ['Image', 'Text']
    );
});

test('link-only media keeps the native keyboard and refuses private sources', async t => {
  const sent = [];
  const run = setup(t, { usages: {} }, p => {
    sent.push(p);
    return ok({});
  });
  await run('telegram', async message => {
    const input = Format.create().addVideo('https://example.org/movie.mp4').addButtonGroup(keys());
    const [receipt] = await message.send(input.value);
    assert.equal(receipt.delivery.degraded, true);
    assert.match(sent[0].format[0].value, /movie.mp4/);
    assert.equal(sent[0].format[1].type, 'BT.group');
    for (const src of ['file:///tmp/test', 'https://account:password@example.org/video', 'base64://AA==']) {
      const [failed] = await message.send(Format.create().addVideo(src).value);
      assert.equal(failed.media.stage, 'prepare');
    }
    assert.equal(sent.length, 1);
  });
});

test('Meta link conversion keeps command replies interactive and respects strict mode', async t => {
  const sent = [];
  const run = setup(t, { usages: {} }, p => {
    sent.push(p);
    return ok({});
  });
  const group = keys().addButton('文档', url, { type: 'link' });
  const input = Format.create().addButtonGroup(group);
  for (const name of ['instagram', 'messenger', 'whatsapp'])
    await run(name, async message => {
      const before = sent.length;
      assert.equal((await message.inspect(input, { strategy: 'strict' })).supported, false);
      assert.equal((await message.send({ format: input, strategy: 'strict' }))[0].media.stage, 'prepare');
      assert.equal(sent.length, before);
      const [result] = await message.send(input.value);
      assert.equal(result.delivery.degraded, true);
      const [label, replies] = sent.at(-1).format;
      assert.equal(label.value, '文档 ' + url);
      assert.equal(replies.type, 'BT.group');
      assert.deepEqual(
        replies.value.flatMap(row => row.value.map(b => b.options.data)),
        ['/menu']
      );
    });
});

test('a definitive Markdown rejection is learned without replay or poisoning native image delivery', async t => {
  let calls = 0;
  const run = setup(t, caps, () => {
    calls++;
    return [denied];
  });
  await run('custom-md', async message => {
    const markdown = Format.create().addMarkdown(Format.createMarkdown().addText('title')).addButtonGroup(keys());
    assert.equal((await message.send(markdown.value))[0].media.stage, 'send');
    assert.equal((await message.inspect(markdown)).supported, false);
    assert.equal((await message.send(markdown.value))[0].media.stage, 'prepare');
    assert.equal(calls, 1);
    assert.equal((await message.inspect(mixed())).plan.actual, 'message');
  });
});

test('QQ group and C2C respect reported native image and text keyboards without Markdown materials', async t => {
  const sent = [];
  const run = setup(
    t,
    {
      usages: { message: { available: true } },
      combinations: { text: { buttonGroup: true }, image: { buttonGroup: true } }
    },
    p => {
      sent.push(p.format.map(item => item.type));
      return ok({ id: '1' });
    }
  );
  for (const privateChat of [false, true]) {
    await run(
      'qq-bot',
      async message => {
        for (const format of [mixed(), Format.create().addText('菜单').addButtonGroup(keys())]) {
          const [receipt] = await message.send({ format });
          assert.equal(receipt.code, ResultCode.Ok);
        }
      },
      'native-qq',
      privateChat
    );
  }
  assert.deepEqual(sent, [
    ['Image', 'BT.group'],
    ['Text', 'BT.group'],
    ['Image', 'BT.group'],
    ['Text', 'BT.group']
  ]);
});

test('QQ Markdown promotion retains detected and explicit image dimensions', async t => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000003e8000007390806000000', 'hex');
  const input = Format.create().addImage(png);
  assert.deepEqual(input.value[0].options, { width: 1000, height: 1849 });
  assert.deepEqual(Format.create().addImage(png, { width: 300, height: 600 }).value[0].options, { width: 300, height: 600 });
  assert.equal(Format.create().addImage(Buffer.from('unknown')).value[0].options, undefined);
  const sent = [];
  const run = setup(t, caps, p => {
    sent.push(p.format[0].value[0].options);
    return ok({ id: '1' });
  });
  const size = { width: 1000, height: 1203 };
  await run(
    'qq-bot',
    async message => {
      await message.send({ format: Format.create().addImage(url, size).addButtonGroup(keys()) });
    },
    'dimensions'
  );
  assert.deepEqual(sent, [size]);
});

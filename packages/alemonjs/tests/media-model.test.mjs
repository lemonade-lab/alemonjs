import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { createTestApp } from 'alemonjs/testing';
import { Format, Media, useMedia, useMessage, ResultCode, getConfig, shutdownLogger } from 'alemonjs';
after(() => {
  getConfig().dispose();
  return shutdownLogger();
});
const resource = {
  kind: 'media-resource',
  type: 'image',
  id: 'image-1',
  reference: 'qqbot-media://image/v1/token',
  owner: { platform: 'qq-bot', botId: 'bot' },
  usage: 'markdown',
  expiration: { mode: 'sliding', windowSeconds: 7776000 }
};
const ok = data => [{ code: ResultCode.Ok, message: 'OK', data }];
const setup = t => {
  const app = createTestApp();
  t.after(() => app.dispose());
  return app;
};
const event = app => app.events.groupMessage({ platform: 'qq-bot', botId: 'bot', groupId: 'g' });

test('image factory is pure, validates one source and preserves legacy nodes', t => {
  const app = setup(t);
  const image = Media.image({ filePath: '/tmp/chart.png' });
  const md = Format.createMarkdown().addImage(image);
  const native = Format.create().addImage(image);
  assert.equal(app.calls.length, 0);
  assert.equal(md.value.value[0].media.kind, 'media-source');
  assert.equal(native.value[0].media.source.filePath, '/tmp/chart.png');
  assert.equal(Format.create().addImage(Buffer.from('x')).value[0].value, 'base64://eA==');
  assert.equal(Format.createMarkdown().addImage('https://example.com/x.png').value.value[0].value, 'https://example.com/x.png');
  assert.throws(() => Media.image({ filePath: 'a', url: 'b' }), /exactly one/);
});

test('ordinary image sources use existing adapters without a resource upload action', async t => {
  const app = setup(t);
  const result = await app.runHandler(async e => {
    await useMessage(e)[0].send(Format.create().addImage(Media.image({ filePath: '/tmp/x.png' })).value);
  }, event(app));
  assert.deepEqual(
    result.actions.map(row => row.name),
    ['message.send']
  );
  assert.equal(result.messages[0].nodes[0].value, 'file:///tmp/x.png');
  assert.equal(result.messages[0].nodes[0].media, undefined);
});

test('nested Markdown resolves resources before delivery and does not mutate reusable sources', async t => {
  const app = setup(t);
  app.actions.on('media.resource.resolve', request => {
    assert.equal(request.payload.params.usage, 'markdown');
    assert.equal(request.payload.BotId, 'bot');
    return ok(resource);
  });
  const image = Media.image({ data: 'eA==' });
  const format = Format.create().addMarkdown(Format.createMarkdown().addBlockquote(Format.createMarkdown().addImage(image)));
  const result = await app.runHandler(async e => useMessage(e)[0].send({ format }), event(app));
  assert.deepEqual(
    result.actions.map(row => row.name),
    ['media.resource.resolve', 'message.send']
  );
  assert.equal(result.messages[0].nodes[0].value[0].value[0].value, resource.reference);
  assert.equal(format.value[0].value[0].value[0].media.kind, 'media-source');
  assert.equal(result.value[0].media.stage, 'send');
  assert.equal(result.value[0].media.resources[0].id, resource.id);
});

test('ownership and usage are checked across the entire message before any upload', async t => {
  const app = setup(t);
  const format = Format.create().addMarkdown(
    Format.createMarkdown()
      .addImage(Media.image({ data: 'eA==' }))
      .addImage({ ...resource, owner: { platform: 'qq-bot', botId: 'other' } })
  );
  const result = await app.runHandler(async e => useMessage(e)[0].send({ format }), event(app));
  assert.equal(result.actions.length, 0);
  assert.equal(result.value[0].media.stage, 'prepare');
  assert.equal(result.value[0].code, ResultCode.Fail);
  assert.equal(result.value[0].media.reason, 'MEDIA_SCOPE_MISMATCH');
  app.actions.on('media.resource.capabilities', () => ok({ usages: {} }));
  const mismatch = await app.runHandler(async e => useMessage(e)[0].send(Format.create().addImage(resource).value), event(app));
  assert.equal(mismatch.messages.length, 0);
  assert.match(mismatch.value[0].message, /different usage/);
});

test('unsupported resolution prevents message delivery rather than silently degrading the image', async t => {
  const app = setup(t);
  app.actions.on('media.resource.capabilities', () => [{ code: ResultCode.Warn, message: 'Unsupported', data: null }]);
  app.actions.on('media.resource.resolve', () => [{ code: ResultCode.Warn, message: 'Unsupported', data: null }]);
  const result = await app.runHandler(
    async e => useMessage(e)[0].send(Format.create().addMarkdown(Format.createMarkdown().addImage(Media.image({ url: 'https://example.com/x.png' }))).value),
    event(app)
  );
  assert.equal(result.messages.length, 0);
  assert.equal(result.value[0].media.stage, 'prepare');
});

test('successful resources survive both delivery failures and partial preparation failures', async t => {
  const app = setup(t);
  let calls = 0;
  app.actions.on('media.resource.resolve', () => (++calls === 1 ? ok(resource) : [{ code: ResultCode.Fail, message: 'quota', data: { code: 40035007 } }]));
  const md = Format.createMarkdown()
    .addImage(Media.image({ data: 'eA==' }))
    .addImage(Media.image({ data: 'eQ==' }));
  const partial = await app.runHandler(async e => useMessage(e)[0].send(Format.create().addMarkdown(md).value), event(app));
  assert.equal(partial.messages.length, 0);
  assert.equal(partial.value[0].media.resources[0].id, resource.id);
  app.actions.on('media.resource.resolve', () => ok(resource));
  app.actions.on('message.send', () => [{ code: ResultCode.Fail, message: 'delivery failed', data: null }]);
  const failed = await app.runHandler(
    async e => useMessage(e)[0].send(Format.create().addMarkdown(Format.createMarkdown().addImage(resource)).value),
    event(app)
  );
  assert.equal(failed.value[0].media.stage, 'send');
  assert.equal(failed.value[0].media.resources[0].id, resource.id);
});

test('resource hooks preserve legacy uploads and expose bot-scoped management actions', async t => {
  const app = setup(t);
  app.actions.on('media.resource.upload', () => ok(resource));
  app.actions.on('media.upload', () => ok({ fileId: 'legacy' }));
  app.actions.on('media.resource.list', () => ok({ Items: [resource] }));
  app.actions.on('media.resource.delete', () => ok({}));
  app.actions.on('media.resource.capabilities', () => ok({ usages: { markdown: { upload: true, list: true, delete: true } } }));
  const result = await app.runHandler(async () => {
    const [media] = useMedia({ Platform: 'qq-bot', BotId: 'bot' });
    assert.equal((await media.upload({ type: 'image', data: 'eA==' })).data.fileId, 'legacy');
    assert.equal((await media.upload({ type: 'image', data: 'eA==', usage: 'markdown' })).data.id, resource.id);
    assert.equal((await media.list({ usage: 'markdown' })).data.Items.length, 1);
    await media.delete(resource);
    await media.capabilities();
  }, event(app));
  assert.deepEqual(
    result.actions.map(row => row.name),
    ['media.upload', 'media.resource.upload', 'media.resource.list', 'media.resource.delete', 'media.resource.capabilities']
  );
});

test('legacy string blockquotes pass through without becoming character arrays', async t => {
  const app = setup(t);
  const nodes = [{ type: 'Markdown', value: [{ type: 'MD.blockquote', value: 'legacy quote' }] }];
  const result = await app.runHandler(async e => useMessage(e)[0].send(nodes), event(app));
  assert.equal(result.messages[0].nodes[0].value[0].value, 'legacy quote');
});

test('structured image preparation snapshots nodes before asynchronous work', async t => {
  const app = setup(t);
  app.actions.on('media.resource.resolve', request => {
    assert.equal(request.payload.params.image.source.data, 'eA==');
    return ok(resource);
  });
  const source = Media.image({ data: 'eA==' });
  const md = Format.createMarkdown().addImage(source);
  const format = Format.create().addMarkdown(md);
  const result = await app.runHandler(() => {
    void useMessage()[0].send(format.value);
    format.addText('later');
    source.source.data = 'eQ==';
  }, event(app));
  assert.equal(result.messages[0].nodes.length, 1);
});

test('console Markdown designs prepare inline images in replies and proactive messages', async t => {
  const app = setup(t);
  const { validateBlocks } = await import('../lib/application/runtime/console/storage.js');
  const { composeBlocks, directFormat } = await import('../lib/application/runtime/console/blocks.js');
  const { resolveValues } = await import('../lib/application/runtime/console/variables.js');
  const canvas = {
    width: 320,
    height: 200,
    background: '#ffffff',
    layers: [{ type: 'text', x: 0, y: 0, width: 300, height: 180, text: '{{sample.list}}', size: 24, bold: false, align: 'left', color: '#111111' }]
  };
  const image = { kind: 'image', canvas };
  const url = 'https://example.org/image.png';
  const markdown = { type: 'markdown', items: [{ kind: 'text', text: '前' }, image, { kind: 'image', url }, { kind: 'raw', text: '后' }] };
  const blocks = validateBlocks([markdown]);
  const values = await resolveValues(blocks, { UserId: 'u' }, { 'sample.list': () => '/目录' });
  assert.equal(values['sample.list'], '/目录');
  const preview = await composeBlocks(blocks, values, { preview: { remaining: 1024 * 1024 } });
  assert.deepEqual(
    preview.parts.map(p => p.type),
    ['text', 'canvas', 'image', 'text']
  );
  const png = preview.parts[1].value;
  assert.equal(Buffer.from(png, 'base64').subarray(1, 4).toString(), 'PNG');
  const { format } = await composeBlocks(blocks, values, {});
  const [md] = format.value;
  assert.equal(format.value.length, 1);
  assert.equal(md.type, 'Markdown');
  assert.deepEqual(
    md.value.map(v => v.type),
    ['MD.text', 'MD.image', 'MD.image', 'MD.content']
  );
  assert.equal(md.value[1].media.source.data, png);
  assert.deepEqual(md.value[1].options, { width: 320, height: 200 });
  assert.equal(md.value[2].value, url);
  assert.deepEqual(md.value[2].options, { width: 208, height: 320 });
  const sized = validateBlocks([
    {
      type: 'markdown',
      items: [
        { ...image, width: 120, height: 80 },
        { kind: 'image', url, width: 360, height: 240 }
      ]
    }
  ]);
  const custom = await composeBlocks(sized, values, {});
  const placed = custom.format.value[0].value;
  assert.deepEqual(
    placed.map(item => item.options),
    [
      { width: 120, height: 80 },
      { width: 360, height: 240 }
    ]
  );
  assert.equal(placed[0].media.source.data, png);
  for (const invalid of [0, -1, 1.5, '160', null, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => validateBlocks([{ type: 'markdown', items: [{ kind: 'image', url, width: invalid }] }]), /正整数/);
    assert.throws(() => validateBlocks([{ type: 'markdown', items: [{ ...image, height: invalid }] }]), /正整数/);
  }
  const target = { scope: 'group', targetId: 'g', BotId: 'bot' };
  app.actions.on('media.resource.resolve', request => {
    assert.equal(request.payload.params.usage, 'markdown');
    assert.equal(request.payload.params.image.source.data, png);
    return ok(resource);
  });
  const result = await app.runHandler(async e => useMessage(e)[0].send({ format }), event(app));
  assert.equal(result.messages[0].nodes[0].value[1].value, resource.reference);
  const direct = await app.runHandler(() => directFormat(format, 'qq-bot', target), event(app));
  assert.equal(direct.value[0].value[1].value, resource.reference);
  assert.equal(direct.value[0].value[2].value, url);
  assert.equal(direct.actions.length, 1);
  assert.throws(
    () =>
      validateBlocks([
        { type: 'canvas', canvas },
        { type: 'markdown', items: [image, image, image] }
      ]),
    /最多 3 张/
  );
  assert.throws(
    () =>
      validateBlocks([
        { type: 'canvas', canvas: { ...canvas, width: 1600, height: 2000 } },
        { type: 'markdown', items: [{ kind: 'image', canvas: { ...canvas, width: 1600, height: 2000 } }] }
      ]),
    /总面积/
  );
  assert.throws(() => validateBlocks([{ type: 'markdown', items: [{ ...image, url }] }]));
  await assert.rejects(() => composeBlocks(blocks, values, { preview: { remaining: 1 } }), /12 MB/);
});

test('console plans ordered image delivery before resolving media, for replies and direct sends', async t => {
  const app = setup(t);
  const { composeBubbles, directFormat } = await import('../lib/application/runtime/console/blocks.js');
  const canvas = { width: 320, height: 200, background: '#ffffff', layers: [] };
  const url = 'https://example.org/image.png';
  const blocks = [
    {
      type: 'markdown',
      items: [
        { kind: 'text', text: '前' },
        { kind: 'image', canvas },
        { kind: 'image', url },
        { kind: 'text', text: '后' }
      ]
    }
  ];
  const shape = messages => messages.map(m => m.format.value.map(v => v.type));
  const onebot = await composeBubbles(blocks, {}, { platform: 'onebot' });
  assert.deepEqual(shape(onebot), [['Markdown', 'Image', 'Image', 'Markdown']]);
  const sent = await app.runHandler(
    e => useMessage(e)[0].send({ format: onebot[0].format }),
    app.events.groupMessage({ platform: 'onebot', botId: 'bot', groupId: 'g' })
  );
  assert.deepEqual(
    sent.actions.map(a => a.name),
    ['message.send']
  );
  const nodes = sent.messages[0].nodes;
  assert.equal(nodes[0].value[0].value, '前');
  assert.ok(nodes[1].value.startsWith('base64://'));
  assert.equal(nodes[2].value, url);
  assert.equal(nodes[3].value[0].value, '后');
  for (const platform of ['discord', 'telegram', 'kook', 'qq-text']) {
    const messages = await composeBubbles(blocks, {}, { platform, direct: true });
    assert.deepEqual(shape(messages), [['Markdown'], ['Image'], ['Image'], ['Markdown']]);
    const sent = await directFormat(messages[1].format, platform, { scope: 'group', targetId: 'g', BotId: 'bot' });
    assert.ok(sent[0].value.startsWith('base64://'));
    const preview = await composeBubbles(blocks, {}, { platform, preview: { remaining: 1048576 } });
    assert.deepEqual(
      preview.map(m => m.parts[0].type),
      ['text', 'canvas', 'image', 'text']
    );
  }
  const gallery = [
    { type: 'image', image: url },
    { type: 'image', image: url + '?second' }
  ];
  for (const platform of ['qq-bot', 'qq-text']) {
    const split = await composeBubbles(gallery, {}, { platform });
    assert.deepEqual(shape(split), [['Image'], ['Image']]);
    const preview = await composeBubbles(gallery, {}, { platform, preview: { remaining: 1048576 } });
    assert.deepEqual(
      preview.map(m => m.parts[0].value),
      gallery.map(b => b.image)
    );
  }
  assert.deepEqual(shape(await composeBubbles(gallery, {}, { platform: 'onebot' })), [['Image', 'Image']]);
  for (const platform of ['qq-bot', 'custom']) {
    assert.deepEqual(shape(await composeBubbles(blocks, {}, { platform })), [['Markdown']]);
  }
  assert.deepEqual(shape(await composeBubbles([...blocks, { type: 'image', image: url }], {}, { platform: 'qq-bot' })), [
    ['Markdown'],
    ['Image'],
    ['Image'],
    ['Markdown'],
    ['Image']
  ]);
  assert.deepEqual(shape(await composeBubbles([...blocks, { type: 'text', text: '下一条', newBubble: true }], {}, { platform: 'onebot' })), [
    ['Markdown', 'Image', 'Image', 'Markdown'],
    ['Text']
  ]);
  await assert.rejects(composeBubbles([{ type: 'markdown', items: Array(17).fill({ kind: 'image', url }) }], {}, { platform: 'discord' }), /16/);
});

test('inspection is read-only, verifies limits and handles unknown quotas without counting a single page', async t => {
  const app = setup(t);
  const caps = { usages: { message: { upload: true, available: true }, markdown: { upload: true, list: true, available: true, maxItems: 0, maxBytes: 1 } } };
  app.actions.on('media.resource.capabilities', () => ok(caps));
  app.actions.on('media.resource.list', () => ok({ Items: [resource], NextCursor: 'more' }));
  const input = Format.create().addMarkdown(Format.createMarkdown().addImage(Media.image({ data: 'YWJj' })));
  const result = await app.runHandler(async e => {
    const [message] = useMessage(e);
    const plan = await message.inspect(input);
    assert.equal(plan.supported, false);
    assert.equal(plan.warnings[0].code, 'MEDIA_TOO_LARGE');
    const fallback = await message.inspect(input, { strategy: 'fallback' });
    assert.equal(fallback.plan.degraded, true);
    assert.equal(fallback.plan.actual, 'message');
    const quota = await useMedia(e)[0].quota({ usage: 'markdown' });
    assert.equal(quota.data.limit, 0);
    assert.equal(quota.data.used, undefined);
    assert.equal(quota.data.remaining, undefined);
  }, event(app));
  assert.deepEqual(result.errors, []);
  assert(result.actions.every(a => ['media.resource.capabilities', 'media.resource.list'].includes(a.name)));
  assert.equal(result.messages.length, 0);
});

test('fallback keeps a conversation-bound image in scope and never drops a second image', async t => {
  const app = setup(t);
  app.actions.on('media.resource.capabilities', () => ok({ usages: { message: { available: true }, markdown: { available: true } } }));
  const native = { ...resource, usage: 'message', reference: 'file-info', target: { scope: 'group', targetId: 'g' } };
  app.actions.on('media.resource.resolve', request => {
    assert.equal(request.payload.params.usage, 'message');
    return ok(native);
  });
  const format = Format.create().addMarkdown(Format.createMarkdown().addImage(native));
  const result = await app.runHandler(async e => {
    const [message] = useMessage(e);
    const [blocked] = await message.send(format.value);
    assert.equal(blocked.media.reason, 'MEDIA_USAGE_UNSUPPORTED');
    const [wrong] = await message.send({ format, strategy: 'fallback', target: { scope: 'group', targetId: 'other' } });
    assert.equal(wrong.media.reason, 'MEDIA_SCOPE_MISMATCH');
    const [sent] = await message.send({ format, strategy: 'fallback' });
    assert.equal(sent.delivery.degraded, true);
    const [multiple] = await message.send({
      format: Format.create().addMarkdown(Format.createMarkdown().addImage(native).addImage(native)),
      strategy: 'fallback'
    });
    assert.equal(multiple.media.reason, 'MEDIA_USAGE_UNSUPPORTED');
  }, event(app));
  assert.deepEqual(result.errors, []);
  assert.equal(result.messages.length, 1);
  assert.equal(result.messages[0].nodes[0].type, 'Image');
});

test('legacy adapters without combination rules keep the original Format payload and reply ID', async t => {
  const app = setup(t);
  const format = Format.create()
    .addText('caption')
    .addImage('https://example.org/image.png')
    .addButtonGroup(Format.createButtonGroup().addButton('Menu', '/menu'));
  app.actions.on('media.resource.capabilities', () => ok({ usages: {} }));
  const result = await app.runHandler(async e => {
    const [message] = useMessage(e);
    assert.equal((await message.inspect(format)).supported, null);
    await message.send({ format, replyId: 'original' });
    await message.send(format.value);
  }, event(app));
  assert.deepEqual(result.errors, []);
  const sends = result.actions.filter(a => a.name === 'message.send');
  assert.equal(sends.length, 2);
  for (const action of sends) assert.deepEqual(action.request.payload.params.format, format.value);
  assert.equal(sends[0].request.payload.params.replyId, 'original');
});

// Exercise real hook and GC code with a local adapter transport. A single
// event stays alive for two waves. The clock advances between waves.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestApp } from 'alemonjs/testing';
import { MediaGC, Format, Media, useMessage, useMedia, ResultCode, shutdownLogger } from 'alemonjs';

const directory = await mkdtemp(join(tmpdir(), 'send-pressure-'));
const app = createTestApp();
const remote = new Map(),
  leased = new Map();
let now = 1700000000000,
  uploads = 0,
  peak = 0,
  lists = 0,
  active = 0,
  unsafe = 0;
const gc = new MediaGC({
  directory,
  namespace: ['qq-bot', 'demo', 'markdown', 'image'],
  now: () => now,
  capability: { upload: true, delete: true, list: true, maxItems: 100 },
  owns: r => r.owner.botId === 'demo',
  validUntil: () => now + 86400000,
  reconcile: { lastUsedAt: r => r.createdAt, takeoverHistory: true, emergencyGraceMs: 5000 },
  isQuota: () => false,
  inventory: async () => {
    lists++;
    return [...remote.values()];
  },
  remove: async r => {
    if (r.id === '1' || [...leased.values()].some(set => set.has(r.id)) || !remote.delete(r.id)) unsafe++;
  }
});
const ok = data => [{ code: ResultCode.Ok, message: 'ok', data }];
app.actions.on('media.resource.capabilities', () => ok({ usages: { markdown: { available: true, upload: true, maxItems: 100 } } }));
for (const action of ['media.resource.upload', 'media.resource.resolve']) {
  app.actions.on(action, async req => {
    const { scopeId, eventScopeId, source, image } = req.payload.params;
    const key = (source ?? image.source).data;
    try {
      const r = await gc.resolve(
        key,
        async () => {
          const id = String(++uploads);
          const item = {
            kind: 'media-resource',
            id,
            type: 'image',
            usage: 'markdown',
            reference: 'qqbot-media://image/v1/' + id,
            owner: { botId: 'demo', platform: 'qq-bot' },
            createdAt: now
          };
          remote.set(id, item);
          peak = Math.max(peak, remote.size);
          return item;
        },
        !!source,
        undefined,
        scopeId,
        eventScopeId
      );
      assert(scopeId);
      await gc.retainScope(scopeId, r.reference);
      if (!leased.has(scopeId)) leased.set(scopeId, new Set());
      leased.get(scopeId).add(r.id);
      return [{ ...ok(r)[0], mediaScope: scopeId }];
    } catch (e) {
      if (e.code !== 'MEDIA_QUOTA_EXCEEDED') throw e;
      return [{ code: ResultCode.Fail, message: 'full', media: { reason: e.code } }];
    }
  });
}
app.actions.on('media.resource.releaseScope', async req => {
  const id = req.payload.params.scopeId;
  leased.delete(id);
  return ok(await gc.releaseScope(id));
});
app.actions.on('message.send', async req => {
  const ref = req.payload.params.format[0].value[0].value;
  const drop = await gc.hold([ref]);
  try {
    await new Promise(resolve => setImmediate(resolve));
    if (!remote.has(ref.split('/').pop())) unsafe++;
    return ok({ id: 'sent' });
  } finally {
    await drop(true);
  }
});
const data = n => Buffer.from('stress-image-' + n).toString('base64');
try {
  const waves = [];
  const event = app.events.groupMessage({ platform: 'qq-bot', botId: 'demo', groupId: 'g' });
  // Check caller-owned message reuse independently of the remote lock cost.
  const probe = createTestApp();
  try {
    let resolved = 0,
      submitted = 0;
    const same = Format.create().addMarkdown(Format.createMarkdown().addImage(Media.image({ data: data(0) })));
    const original = structuredClone(same.value);
    probe.actions.on('media.resource.capabilities', () => ok({ usages: { markdown: { available: true, upload: true, maxItems: 100 } } }));
    probe.actions.on('media.resource.resolve', req => {
      assert.equal(req.payload.params.image.source.data, data(0));
      const id = String(++resolved);
      return ok({
        kind: 'media-resource',
        id,
        type: 'image',
        usage: 'markdown',
        reference: 'qqbot-media://image/v1/' + id,
        owner: { botId: 'demo', platform: 'qq-bot' }
      });
    });
    probe.actions.on('message.send', req => {
      assert.equal(req.payload.params.format[0].value[0].value, 'qqbot-media://image/v1/' + ++submitted);
      return ok({ id: 'sent' });
    });
    const replay = await probe.runHandler(async e => {
      const [message] = useMessage(e);
      for (let i = 0; i < 10000; i++) {
        const [receipt] = await message.send({ format: same, strategy: 'strict' });
        assert.equal(receipt.code, ResultCode.Ok);
      }
    }, probe.events.groupMessage({ platform: 'qq-bot', botId: 'demo', groupId: 'g' }));
    assert.deepEqual(replay.errors, []);
    assert.deepEqual(same.value, original);
    assert.equal(submitted, 10000);
    console.log(JSON.stringify({ resolved, submitted, mutated: false }));
  } finally {
    await probe.dispose();
  }
  const result = await app.runHandler(async e => {
    const [message] = useMessage(e);
    const saved = await useMedia(e)[0].upload({ type: 'image', usage: 'markdown', data: data(0) });
    assert.equal(saved.data.id, '1');
    for (let wave = 0; wave < 2; wave++) {
      let delivered = 0;
      for (let i = 0; i < 89; i += 2) {
        await Promise.all(
          Array.from({ length: Math.min(2, 89 - i) }, async (_, j) => {
            const format = Format.create().addMarkdown(Format.createMarkdown().addImage(Media.image({ data: data(wave * 89 + i + j + 1) })));
            const [receipt] = await message.send({ format, strategy: 'strict' });
            if (receipt.code === ResultCode.Ok) delivered++;
            else assert.equal(receipt.media.reason, 'MEDIA_QUOTA_EXCEEDED');
          })
        );
      }
      active = [...leased.values()].reduce((n, set) => n + set.size, 0);
      waves.push({ delivered, held: active });
      now += 60001;
    }
  }, event);
  if (result.errors.length) throw result.errors[0];
  console.log(JSON.stringify({ waves, uploads, peak, lists, unsafe, remaining: leased.size }));
  assert.equal(unsafe, 0);
  assert.equal(leased.size, 0);
  assert(peak <= 90);
  assert.deepEqual(
    waves,
    process.argv.includes('--previous')
      ? [
          { delivered: 89, held: 90 },
          { delivered: 0, held: 90 }
        ]
      : [
          { delivered: 89, held: 1 },
          { delivered: 89, held: 1 }
        ]
  );
} finally {
  gc.close();
  await app.dispose();
  await shutdownLogger();
  await rm(directory, { recursive: true, force: true });
}

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from 'alemonjs/testing';
import { Format, Media, ResultCode, useMedia, useMessage, logger, shutdownLogger } from 'alemonjs';
import { runMediaEvent, mediaEventId, acknowledgeMediaScope, withoutMediaEvent, disposeMediaEvents } from '../lib/common/media-event.js';
import { trackRuntimeTask } from '../lib/common/runtime-scope.js';

after(() => shutdownLogger());

const resource = {
  kind: 'media-resource',
  id: '1',
  type: 'image',
  usage: 'markdown',
  reference: 'qqbot-media://image/v1/ref',
  owner: { platform: 'qq-bot', botId: 'demo' }
};
const source = { type: 'image', usage: 'markdown', data: 'dGVzdA==' };
const format = () => Format.create().addMarkdown(Format.createMarkdown().addImage(Media.image({ data: source.data })));
const ok = data => [{ code: ResultCode.Ok, message: 'ok', data }];

function setup(t, legacy = false) {
  const app = createTestApp();
  t.after(() => app.dispose());
  const calls = [],
    released = [];
  const run = handler => app.runHandler(handler, app.events.groupMessage({ platform: 'qq-bot', botId: 'demo', groupId: 'g' }));
  for (const action of ['media.resource.upload', 'media.resource.resolve']) {
    app.actions.on(action, request => {
      const id = request.payload.params.scopeId;
      calls.push(id);
      return [{ ...ok(resource)[0], ...(!legacy && { mediaScope: id }) }];
    });
  }
  app.actions.on('media.resource.releaseScope', req => {
    released.push(req.payload.params.scopeId);
    return ok(true);
  });
  return { app, calls, released, run };
}

test('development warns once even without S3', async t => {
  const previous = process.env.NODE_ENV;
  t.after(() => {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  });
  const { run } = setup(t);
  const warnings = [];
  t.mock.method(logger, 'warn', msg => {
    if (String(msg).startsWith('[Media]')) warnings.push(msg);
  });
  process.env.NODE_ENV = 'production';
  await run(async e => {
    useMedia(e);
  });
  assert.equal(warnings.length, 0);
  process.env.NODE_ENV = 'development';
  await run(async e => {
    useMedia(e);
    useMedia(e);
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /框架内部临时.*不保证.*主动上传.*GC.*Hook.*持久化存储桶/);
});

test('manual and automatic leases release at event and message completion respectively', async t => {
  const { calls, released, run } = setup(t);
  await run(async e => {
    await Promise.all([useMedia(e)[0].upload(source), useMedia(e)[0].upload(source)]);
    await useMessage(e)[0].send({ format: format() });
    assert.deepEqual(released, [calls[2]]);
  });
  assert.equal(calls.length, 3);
  assert.match(calls[0], /^[a-f0-9-]{36}$/);
  assert.equal(calls[0], calls[1]);
  assert.notEqual(calls[0], calls[2]);
  assert.deepEqual(released, [calls[2], calls[0]]);
});

test('parallel events isolate leases even on exception; old adapters receive no scope actions', async t => {
  const { calls, released, run } = setup(t);
  const result = await Promise.allSettled(
    Array.from({ length: 100 }, (_, i) =>
      run(async e => {
        await useMedia(e)[0].upload(source);
        if (i % 2) throw Error('handler failure');
      })
    )
  );
  assert.equal(result.filter(r => r.status === 'rejected').length, 50);
  assert.equal(new Set(calls).size, 100);
  assert.deepEqual(released.sort(), calls.sort());
  const old = setup(t, true);
  await old.run(e => useMedia(e)[0].upload(source));
  assert.deepEqual(old.released, []);
});

test('detached tracked work retains ownership; background callbacks and late tasks cannot resurrect it', async () => {
  const ready = Promise.withResolvers(),
    done = Promise.withResolvers();
  let id;
  const actions = [];
  await runMediaEvent(async () => {
    id = mediaEventId('plugin');
    acknowledgeMediaScope(id, 'demo', async action => {
      actions.push(action);
      done.resolve();
    });
    assert.equal(
      withoutMediaEvent(() => mediaEventId()),
      undefined
    );
    trackRuntimeTask(ready.promise.then(() => assert.equal(mediaEventId('plugin'), id)));
  });
  assert.deepEqual(actions, []);
  ready.resolve();
  await done.promise;
  assert.deepEqual(actions, ['media.resource.releaseScope']);
});

test('unload and late acknowledgement release exactly once for each owner', async () => {
  const calls = [];
  await runMediaEvent(async () => {
    const id = mediaEventId('stopping');
    const notify = async action => {
      calls.push(action);
    };
    acknowledgeMediaScope(id, 'demo', notify);
    await disposeMediaEvents('stopping');
    assert.equal(mediaEventId(), undefined);
    acknowledgeMediaScope(id, 'late', notify);
  });
  assert.deepEqual(calls, ['media.resource.releaseScope', 'media.resource.releaseScope']);
});

test('concurrent sends sharing a reference release independently on success and failure', { timeout: 5000 }, async t => {
  const { app, calls, released, run } = setup(t);
  const pending = Promise.withResolvers(),
    started = Promise.withResolvers();
  let submitted = 0;
  app.actions.on('message.send', async () => {
    if (++submitted === 1) {
      started.resolve();
      await pending.promise;
      throw Error('ambiguous send');
    }
    return ok({ id: 'sent' });
  });
  await run(async e => {
    const [message] = useMessage(e);
    const first = message.send({ format: format() });
    await started.promise;
    const [second] = await message.send({ format: format() });
    assert.equal(second.code, ResultCode.Ok);
    assert.notEqual(calls[0], calls[1]);
    assert.deepEqual(released, [calls[1]]);
    pending.resolve();
    const [failed] = await first;
    assert.notEqual(failed.code, ResultCode.Ok);
    assert.deepEqual(released, [calls[1], calls[0]]);
  });
  assert.equal(submitted, 2);
});

test('partial multi-image preparation failure releases acquired handles without dispatch', async t => {
  const { app, released, run } = setup(t);
  let calls = 0,
    first,
    submitted = 0;
  app.actions.on('media.resource.resolve', req => {
    const id = req.payload.params.scopeId;
    if (!calls++) {
      first = id;
      return [{ ...ok(resource)[0], mediaScope: id }];
    }
    assert.equal(id, first);
    return [{ code: ResultCode.Fail, message: 'denied' }];
  });
  app.actions.on('message.send', () => {
    submitted++;
    return ok({});
  });
  await run(async e => {
    const md = Format.createMarkdown()
      .addImage(Media.image({ data: source.data }))
      .addImage(Media.image({ data: source.data }));
    const [r] = await useMessage(e)[0].send({ format: Format.create().addMarkdown(md) });
    assert.equal(r.media.stage, 'prepare');
    assert.equal(calls, 2);
    assert.deepEqual(released, [first]);
  });
  assert.equal(submitted, 0);
});

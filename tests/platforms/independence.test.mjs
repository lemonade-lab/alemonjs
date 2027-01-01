import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const platforms = JSON.parse(await readFile(new URL('../../scripts/social-platforms.json', import.meta.url), 'utf8'));

for (const name of platforms) {
  test(`${name}: owns its framework connection and cleans up independently`, async t => {
    const directory = new URL(`../../packages/${name}/`, import.meta.url);
    const manifest = JSON.parse(await readFile(new URL('package.json', directory), 'utf8'));
    // Each published package must work with its SDK and the existing framework alone.
    for (const dependency of Object.keys(manifest.dependencies ?? {})) {
      assert.ok(!dependency.startsWith('@alemonjs/'), `${name} must not depend on another adapter package`);
    }
    for (const file of await readdir(new URL('src/', directory))) {
      const source = await readFile(new URL(`src/${file}`, directory), 'utf8');
      assert.doesNotMatch(source, /(?:from|import)\s*['"](?:@alemonjs\/|\.\.\/\.\.\/)/);
    }
    const entry = await import(new URL('src/index.ts', directory));
    const startName = 'start' + name.split('-').map(part => part[0].toUpperCase() + part.slice(1)).join('');
    const events = [];
    let action;
    let api;
    let stops = 0;
    let onSend;
    const before = ['SIGINT', 'SIGTERM', 'disconnect'].map(signal => process.listenerCount(signal));
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    const runtime = await entry[startName]({}, {
      send: event => {
        onSend?.();
        events.push(event);
      },
      onactions: handler => { action = handler; },
      onapis: handler => { api = handler; }
    }, context => ({
      client: { echo: value => value },
      actions: { 'message.send.user': payload => ({ id: payload.UserId }) },
      start: () => {
        context.ready('bot');
        context.emit({ user: 'user', id: 'message', private: true, text: 'hello' });
      },
      stop: async () => { stops++; }
    }));
    t.after(runtime.stop);
    assert.equal(events[0].Platform, name);
    assert.equal(events[1].Platform, name);
    assert.equal(events[1].name, 'private.message.create');
    assert.equal(events[1].MessageText, 'hello');
    const replay = () => runtime.context.emit({ user: 'user', id: 'message', private: true, text: 'hello' });
    now += 600_000;
    replay();
    assert.equal(events.length, 2, 'duplicate must not extend the original window');
    now++;
    replay();
    assert.equal(events.length, 3, 'idle duplicates expire without an intervening message');
    const retry = () => runtime.context.emit({ user: 'user', id: 'retry', private: true, text: 'retry' });
    onSend = () => { throw new Error('transport failed'); };
    assert.throws(retry, /transport failed/);
    onSend = () => {
      onSend = undefined;
      retry();
    };
    retry();
    await Promise.all(Array.from({ length: 32 }, () => Promise.resolve().then(retry)));
    assert.equal(events.length, 4, 'failed sends can retry, synchronous reentry and queued duplicates only deliver once');
    const emitId = id => runtime.context.emit({ user: 'user', id, private: true, text: 'capacity' });
    for (let i = 0; i < 4998; i++) emitId(String(i));
    replay();
    assert.equal(events.length, 5002, 'exactly 5000 keys fit, duplicate reads do not refresh order');
    emitId('overflow');
    replay();
    assert.equal(events.length, 5004, 'oldest key is eligible again after eviction');
    events.length = 0;
    const result = await new Promise(resolve => action({ action: 'message.send.user', payload: { UserId: 'target' } }, resolve));
    assert.equal(result[0].data.id, 'target');
    const native = await new Promise(resolve => api({ payload: { key: 'echo', params: ['value'] } }, resolve));
    assert.equal(native[0].data, 'value');
    await runtime.stop();
    await runtime.stop();
    emitId('after-stop');
    assert.equal(events.length, 0);
    assert.equal(stops, 1);
    assert.deepEqual(['SIGINT', 'SIGTERM', 'disconnect'].map(signal => process.listenerCount(signal)), before);
  });
}

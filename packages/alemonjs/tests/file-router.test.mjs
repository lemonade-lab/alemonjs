import module from 'node:module';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  ChildrenApp,
  Middleware,
  MiddlewareTree,
  Response,
  ResponseMiddleware,
  ResponseTree,
  registerRuntimeApp,
  updateRuntimeAppStatus,
  expendSubscribe,
  getSubscribeList,
  getChildrenApp,
  getRuntimeApp,
  loadChildren,
  shutdownLogger
} from 'alemonjs';
import { createFileRouter, createFileRouterFromFiles, discoverFiles } from 'alemonjs/router';
import { createTestApp } from 'alemonjs/testing';

after(() => shutdownLogger());

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'file router #'));
  const app = createTestApp();
  t.after(async () => {
    await app.dispose();
    await rm(dir, { recursive: true, force: true });
  });
  const put = async (name, code = '') => {
    const path = join(dir, 'app', name);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, code);
    return path;
  };
  await put('package.json', '{"type":"module"}');
  // Keep the observer outside the reloaded module graph.
  const track = pathToFileURL(join(dir, 'track.mjs')).href;
  await writeFile(new URL(track), 'export const calls = []; export const stores = [];');
  const { calls, stores } = await import(track);
  const handler = (name, label, action = 'next()', select = 'message.create', regular = 'undefined') =>
    put(
      name,
      `
      import { calls } from '${track}';
      export const regular = ${regular};
      export default { select: '${select}', current(event, next) { calls.push('${label}'); ${action}; } };
    `
    );
  return { app, put, calls, stores, handler, track };
}

test('discoverFiles accepts entry paths and file URLs and respects directory-specific conventions', async t => {
  const { put } = await fixture(t);
  const entry = await put('index.js');
  assert.deepEqual(discoverFiles(entry), []);
  for (const file of [
    'apps/res.ts',
    'apps/mw.js',
    'response/a/res.x.tsx',
    'response/a/mw.auth.jsx',
    'middleware/mw.js',
    'middleware/res.ts',
    'response/resume.ts',
    'response/res.mjs'
  ]) {
    await put(file);
  }
  const files = discoverFiles(pathToFileURL(entry));
  assert.deepEqual(files, discoverFiles(entry));
  assert.deepEqual(files.map(f => f.name).sort(), ['mw.auth.jsx', 'mw.js', 'res.ts', 'res.x.tsx']);
  const selected = createFileRouterFromFiles(files.filter(f => f.kind === 'response'));
  for (const name of ['one', 'two']) {
    const store = selected.fileRouter(name);
    assert.deepEqual(
      store.response.map(f => f.stateKey),
      [name + ':apps', name + ':response:a']
    );
    assert.deepEqual(store.middleware, []);
    assert.deepEqual(store.responseMiddleware, {});
  }
});

for (const mode of ['auto', 'manual', 'explicit-only']) {
  test(mode + ' registration preserves matching, directory gates, next and lifecycle', async t => {
    const { app, put, calls, stores, handler, track } = await fixture(t);
    const api = import.meta.resolve('alemonjs/router');
    const entry = await put(
      'index.js',
      `
      import { createFileRouter } from '${api}';
      import { stores } from '${track}';
      export default { _name: 'app', callback: {
        ${mode === 'auto' ? '' : mode === 'manual' ? 'register: () => createFileRouter(import.meta.url),' : 'register: () => undefined,'}
        onMounted(store) { stores.push(store); },
        onReady(store) { stores.push(store); }
      } };
    `
    );
    await handler('middleware/mw.js', 'global');
    await handler('apps/old/res.js', 'legacy');
    await handler('response/mw.js', 'root', 'return true');
    await handler('response/user/mw.js', 'wrong-event', 'return false', 'other');
    await handler('response/user/a/res.js', 'a', 'next()', 'message.create', '/^hello$/');
    await handler('response/user/b/res.js', 'b', 'return false');
    await handler('response/user/c/res.js', 'unreachable');
    await app.run(() => loadChildren(entry, 'sample'));
    const enabled = mode !== 'explicit-only';
    assert.equal(
      app.run(() => getRuntimeApp('sample').capabilities.event),
      enabled
    );
    assert.equal(stores.length, 2);
    assert.equal(stores[0], stores[1]);
    assert.equal(stores[0].response.length, enabled ? 4 : 0);
    assert.deepEqual(Object.keys(stores[0].responseMiddleware), enabled ? ['sample:response', 'sample:response:user'] : []);
    for (const [id, text] of ['hello', 'other', 'hello'].entries()) {
      calls.length = 0;
      await app.dispatch(app.events.groupMessage({ text, userId: String(id + 1) }));
      assert.deepEqual(calls, enabled ? ['global', 'legacy', 'root', ...(text === 'hello' ? ['a'] : []), 'b'] : []);
    }
  });
}

test('testing mount combines explicit routes with files and removes both on unmount', async t => {
  const { app, put, handler, calls } = await fixture(t);
  const entry = await put('index.js');
  await handler('response/res.js', 'file');
  await app.mount(
    {
      ...createFileRouter(entry),
      responseRouter: {
        current: [
          {
            handler: async () => (_, next) => {
              calls.push('route');
              next();
            }
          }
        ]
      }
    },
    { onMounted: store => assert.equal(store.response[0].appName, 'demo') },
    'demo'
  );
  await app.dispatch(app.events.groupMessage({ userId: String(calls.length) }));
  assert.deepEqual(calls, ['route', 'file']);
  await app.unmount('demo');
  await app.dispatch(app.events.groupMessage({ userId: String(calls.length) }));
  assert.deepEqual(calls, ['route', 'file']);
});

test('manual registration reloads edited handlers and tracks added and removed files', { skip: !module.registerHooks }, async t => {
  const { prepareAppGeneration } = await import('../lib/application/runtime/load-modules/app-import.js');
  const { app, put, handler, calls } = await fixture(t);
  const entry = await put(
    'index.js',
    `
    import { createFileRouter } from '${import.meta.resolve('alemonjs/router')}';
    export default { _name: 'app', callback: { register: () => createFileRouter(import.meta.url) } };
  `
  );
  for (const version of ['v1', 'v2', 'v3']) {
    await handler('response/res.js', version);
    if (version === 'v2') {
      await handler('response/new/res.js', 'added');
    } else if (version === 'v3') {
      await rm(join(dirname(entry), 'response/new/res.js'));
    }
    await app.run(() => {
      prepareAppGeneration('example', dirname(entry))();
      return loadChildren(entry, 'example');
    });
    await app.dispatch(app.events.groupMessage({ userId: version }));
    await app.unmount('example');
  }
  assert.deepEqual(calls, ['v1', 'v2', 'added', 'v3']);
});

test('re-registering replaces discovered files without removing explicitly pushed handlers', async t => {
  const { app, put, handler } = await fixture(t);
  const entry = await put('index.js');
  await handler('response/res.js', 'file');
  await handler('middleware/mw.js', 'mw');
  await handler('response/mw.js', 'gate', 'return true');
  const config = createFileRouter(entry);
  app.run(() => {
    const instance = new ChildrenApp('sample');
    const pinned = { appName: 'sample', input: dirname(entry), dir: dirname(entry), path: entry, name: 'index.js', stateKey: 'sample:pinned' };
    instance.pushResponse([pinned]);
    instance.register(config);
    instance.register(config);
    instance.on();
    const registered = getChildrenApp('sample');
    assert.deepEqual(
      registered.response.map(item => item.name),
      ['index.js', 'res.js']
    );
    assert.equal(registered.middleware.length, 1);
    assert.deepEqual(Object.keys(registered.middlewareResponse), ['sample:response']);
    instance.register({});
    instance.on();
    const cleared = getChildrenApp('sample');
    assert.deepEqual(cleared.response, [pinned]);
    assert.deepEqual(cleared.middleware, []);
    assert.deepEqual(cleared.middlewareResponse, {});
    instance.un();
  });
});

test('manual filtered registration bypasses automatic discovery and honors blocked directories', async t => {
  const { app, put, handler, calls, track } = await fixture(t);
  const entry = await put(
    'index.js',
    `
    import { defineChildren } from '${import.meta.resolve('alemonjs')}';
    import { discoverFiles, createFileRouterFromFiles } from '${import.meta.resolve('alemonjs/router')}';
    export default defineChildren({
      register() {
        return createFileRouterFromFiles(discoverFiles(import.meta.url).filter(file => file.name !== 'res.ignore.js'));
      }
    });
  `
  );
  await handler('apps/res.ignore.js', 'excluded');
  await handler('response/mw.js', 'gate', "return event.MessageText === 'allow'");
  await put(
    'response/user/res.js',
    `
    import { onResponse } from '${import.meta.resolve('alemonjs')}';
    import { calls } from '${track}';
    calls.push('import');
    export default onResponse(['message.create'], async () => { calls.push('allowed'); });
  `
  );
  await app.run(() => loadChildren(entry, 'filtered'));
  assert.deepEqual(calls, []);
  for (const [i, text] of ['deny', 'allow', 'allow'].entries()) {
    await app.dispatch(app.events.groupMessage({ text, userId: String(i + 1) }));
  }
  assert.deepEqual(calls, ['gate', 'gate', 'import', 'allowed', 'gate', 'allowed']);
});

for (const decision of ['continue', 'stop']) {
  test('file errors respect onEventError ' + decision + ' and retain application identity', async t => {
    const { app, put, handler, calls } = await fixture(t);
    const entry = await put('index.js');
    await put('apps/res.js', "throw new Error('file fixture failure')");
    await handler('response/res.js', 'next');
    const errors = [];
    await app.mount(
      createFileRouter(entry),
      {
        onEventError({ appName, phase, error }) {
          errors.push([appName, phase, error.message]);
          return decision === 'continue' ? 'continue' : undefined;
        }
      },
      'sample'
    );
    await assert.rejects(app.dispatch(app.events.groupMessage()), /file fixture failure/);
    assert.deepEqual(errors, [['sample', 'response', 'file fixture failure']]);
    assert.deepEqual(calls, decision === 'continue' ? ['next'] : []);
  });
}

test('automatic and manual mounts share ordering and keep independent ownership when one unloads', async t => {
  const { app, put, handler, calls } = await fixture(t);
  const auto = await put('auto/index.js', "export default { _name: 'app', callback: {} };");
  const manual = await put(
    'manual/index.js',
    `
    import { createFileRouter } from '${import.meta.resolve('alemonjs/router')}';
    export default { _name: 'app', callback: { register: () => createFileRouter(import.meta.url) } };
  `
  );
  for (const name of ['auto', 'manual']) {
    await handler(name + '/middleware/mw.js', name + ':mw');
    await handler(name + '/response/user/mw.js', name + ':gate', 'return true');
    await handler(name + '/response/user/res.js', name + ':res');
  }
  await app.run(() => loadChildren(auto, 'auto'));
  await app.run(() => loadChildren(manual, 'manual'));
  await app.dispatch(app.events.groupMessage({ userId: 'first' }));
  assert.deepEqual(calls, ['auto:mw', 'manual:mw', 'auto:gate', 'auto:res', 'manual:gate', 'manual:res']);
  calls.length = 0;
  await app.unmount('auto');
  await app.dispatch(app.events.groupMessage({ userId: 'second' }));
  assert.deepEqual(calls, ['manual:mw', 'manual:gate', 'manual:res']);
});

for (const flags of ['', 'g', 'y', 'gy']) {
  test('file match runs once per event and preserves regexp state: /' + flags, async t => {
    const { app, put, calls, track } = await fixture(t);
    const entry = await put('index.js');
    const patterns = [];
    for (const [path, label] of [
      ['middleware/mw.js', 'global'],
      ['response/mw.js', 'gate'],
      ['response/res.js', 'response']
    ]) {
      const file = await put(
        path,
        `
        import { calls } from '${track}';
        export const regular = /^hello$/${flags};
        export let checks = 0;
        regular.test = function (text) { checks++; return RegExp.prototype.test.call(this, text); };
        export default { select: ['message.create'], current(_, next) { calls.push('${label}'); next(); } };
      `
      );
      patterns.push(await import(pathToFileURL(file)));
    }
    await app.mount(createFileRouter(entry));
    for (const [id, text] of ['hello', 'hello', 'other', 'hello', 'hello'].entries()) {
      calls.length = 0;
      if (id === 3) {
        for (const { regular } of patterns) regular.lastIndex = 2;
      }
      await app.dispatch(app.events.groupMessage({ text, userId: String(id + 1) }));
      assert.deepEqual(calls, text === 'hello' ? ['global', 'gate', 'response'] : []);
      for (const mod of patterns) {
        assert.equal(mod.checks, id + 1);
        assert.equal(mod.regular.lastIndex, id >= 3 ? 2 : 0);
      }
    }
  });
}

test('same-directory middleware conflicts warn at registration and keep the last file only', async t => {
  const { app, put, handler, calls } = await fixture(t);
  const entry = await put('index.js');
  await handler('response/user/mw.first.js', 'first', 'return true');
  await handler('response/user/mw.second.js', 'second', 'return true');
  await handler('response/user/res.js', 'response');
  const files = discoverFiles(entry).sort((a, b) => b.name.localeCompare(a.name));
  const warn = t.mock.method(console, 'warn', () => {});
  await app.mount(createFileRouterFromFiles(files), {}, 'demo');
  assert.equal(warn.mock.callCount(), 1);
  const warning = warn.mock.calls[0].arguments.join(' ');
  assert.match(warning, /demo:response:user/);
  assert.match(warning, /mw\.first\.js/);
  assert.match(warning, /mw\.second\.js/);
  for (const userId of ['one', 'two']) await app.dispatch(app.events.groupMessage({ userId }));
  assert.deepEqual(calls, ['first', 'response', 'first', 'response']);
  assert.equal(warn.mock.callCount(), 1);
});

test('explicit router without files preserves next(true) and stateful regexp matches', async t => {
  const { app, calls } = await fixture(t);
  const regular = /^hello$/gy;
  await app.mount({
    middlewareRouter: {
      current: [
        {
          handler: async () => (_, next) => {
            calls.push('mw');
            next(true);
          }
        }
      ]
    },
    responseRouter: {
      current: [
        {
          regular,
          handler: async () => (_, next) => {
            calls.push('route');
            next();
          }
        }
      ]
    }
  });
  for (const userId of ['a', 'b', 'c']) await app.dispatch(app.events.groupMessage({ text: 'hello', userId }));
  assert.deepEqual(calls, ['mw', 'route', 'mw', 'route', 'mw', 'route']);
  assert.equal(regular.lastIndex, 0);
});

test('a directory middleware without response files is still an active file tree', async t => {
  const { app, put, handler, calls } = await fixture(t);
  const entry = await put('index.js');
  await handler('response/user/mw.js', 'gate', 'return true');
  await app.mount(createFileRouter(entry));
  await app.dispatch(app.events.groupMessage());
  assert.deepEqual(calls, ['gate']);
});

test('empty file phases skip traversal and consume only their own next flag', async () => {
  const { createFileTreeStep } = await import('../lib/application/runtime/event-processor-cycleFiles.js');
  for (const phase of ['response', 'middleware']) {
    const children = new Map();
    children.keys = () => assert.fail('empty tree must not be traversed');
    const calls = [];
    const run = createFileTreeStep({}, 'message.create', (...args) => calls.push(args), { files: [], children }, assert.fail, phase);
    run();
    run(true);
    run(true, false, true);
    assert.deepEqual(calls, [[], [], [false, true]]);
  }
});

test('cached regexp errors restore lastIndex and honor the existing continue policy', async t => {
  const { app, put, calls, handler } = await fixture(t);
  const entry = await put('index.js');
  const path = await put(
    'apps/res.js',
    `
    export const regular = /^ok$/g;
    regular.lastIndex = 4;
    regular.test = function(text) {
      if (text === 'broken') {
        this.lastIndex = 8;
        throw new Error('bad match');
      }
      return RegExp.prototype.test.call(this, text);
    };
    export default { select: 'message.create', current(_, next) { next(); } };
  `
  );
  await handler('response/res.js', 'fallback', 'return false', 'message.create', "'^broken$'");
  const errors = [];
  await app.mount(createFileRouter(entry), {
    onEventError({ error }) {
      errors.push(error.message);
      return 'continue';
    }
  });
  await app.dispatch(app.events.groupMessage({ text: 'ok', userId: 'a' }));
  await assert.rejects(app.dispatch(app.events.groupMessage({ text: 'broken', userId: 'b' })), /bad match/);
  assert.deepEqual(errors, ['bad match']);
  assert.deepEqual(calls, ['fallback']);
  assert.equal((await import(pathToFileURL(path))).regular.lastIndex, 4);
});

test('custom roots replace defaults, respect list order, and preserve local and global middleware', async t => {
  const { app, put, handler, calls } = await fixture(t);
  const entry = await put('index.js');
  await handler('apps/res.js', 'ignored');
  await handler('response/res.js', 'ignored');
  await handler('middleware/mw.js', 'ignored');
  await handler('features/account/guard.auth.js', 'gate', 'return true');
  await handler('features/account/action.login.js', 'login');
  await handler('features/account/action.profile.js', 'profile');
  await handler('features/account/res.js', 'ignored');
  await handler('other/action.js', 'other');
  await handler('features/shared/guard.js', 'global');
  const options = {
    response: ['other', 'features', './features', 'features/account'],
    middleware: 'features/shared',
    responsePattern: /^action(?:\..+)?\.js$/g,
    middlewarePattern: /^guard(?:\..+)?\.js$/y
  };
  options.responsePattern.lastIndex = 5;
  options.middlewarePattern.lastIndex = 3;
  const files = discoverFiles(pathToFileURL(entry), options);
  assert.equal(files.length, 5);
  assert.deepEqual(files, discoverFiles(entry, options));
  assert.equal(options.responsePattern.lastIndex, 5);
  assert.equal(options.middlewarePattern.lastIndex, 3);
  await app.mount(createFileRouter(entry, options), {
    onMounted(store) {
      assert.deepEqual(
        store.response.map(f => f.stateKey),
        ['main:other', 'main:features:account', 'main:features:account']
      );
      assert.deepEqual(Object.keys(store.responseMiddleware), ['main:features:account']);
      assert.equal(store.middleware[0].stateKey, 'main:features:shared');
    }
  });
  await app.dispatch(app.events.groupMessage());
  assert.deepEqual(calls, ['global', 'other', 'gate', 'login', 'profile']);
});

test('empty lists disable each scan independently, apps keeps the legacy response-only convention', async t => {
  const { put } = await fixture(t);
  const entry = await put('index.js');
  for (const name of ['apps/res.js', 'apps/mw.js', 'middleware/mw.js', 'response/mw.js', 'response/res.js']) await put(name);
  assert.deepEqual(discoverFiles(entry, {}), discoverFiles(entry));
  assert.deepEqual(discoverFiles(entry, { response: [], middleware: [] }), []);
  assert.deepEqual(
    discoverFiles(entry, { response: [] }).map(f => f.kind),
    ['middleware']
  );
  assert.deepEqual(
    discoverFiles(entry, { response: ['./apps', 'missing'], middleware: [] }).map(f => f.kind),
    ['response']
  );
  assert.deepEqual(
    discoverFiles(entry, { response: 'response', middleware: [] })
      .map(f => f.kind)
      .sort(),
    ['response', 'responseMiddleware']
  );
});

test('custom discovery accepts a root directory gate and filters before lazy loading', async t => {
  const { put, app, handler, calls } = await fixture(t);
  const entry = await put('index.js');
  await handler('gate.js', 'gate', 'return true');
  await handler('nested/cmd.js', 'cmd');
  await handler('nested/excluded.js', 'excluded');
  await app.mount(createFileRouter(entry, { response: '.', middleware: [], responsePattern: /^cmd\.js$/, middlewarePattern: /^gate\.js$/ }));
  await app.dispatch(app.events.groupMessage());
  assert.deepEqual(calls, ['gate', 'cmd']);
});

test('legacy views invalidate on readiness, replacement and unload, including directory middleware', async t => {
  const { put } = await fixture(t);
  const entry = await put('index.js');
  for (const path of ['response/mw.js', 'response/user/mw.js', 'response/user/res.js', 'middleware/mw.js']) await put(path);
  const name = 'legacy-file-view';
  const instance = new ChildrenApp(name);
  const responses = new Response();
  const middleware = new Middleware();
  const gates = new ResponseMiddleware();
  const responseTree = new ResponseTree();
  const middlewareTree = new MiddlewareTree();
  const assertActive = active => {
    assert.equal(
      responses.value.some(f => f.appName === name),
      active
    );
    assert.equal(
      middleware.value.some(f => f.appName === name),
      active
    );
    assert.equal(responseTree.value.children.has(name), active);
    assert.equal(middlewareTree.value.children.has(name), active);
    assert.deepEqual(
      gates.find(name, name + ':response:user').map(f => f.stateKey),
      active ? [name + ':response:user', name + ':response'] : []
    );
  };
  t.after(() => instance.un());
  registerRuntimeApp({ name, kind: 'plugin', enabled: true, status: 'loading', rootDir: dirname(entry), mainPath: entry });
  instance.register(createFileRouter(entry));
  instance.on();
  assertActive(false);
  updateRuntimeAppStatus(name, 'ready');
  assertActive(true);
  assert.equal(responseTree.value, responseTree.value);
  updateRuntimeAppStatus(name, 'disposed');
  assertActive(false);
  updateRuntimeAppStatus(name, 'ready');
  assertActive(true);
  instance.register({});
  instance.on();
  assertActive(false);
  instance.register(createFileRouter(entry));
  instance.on();
  assertActive(true);
  instance.un();
  assertActive(false);
});

test('shared views and dispatch isolate identical names in simultaneous runtimes', async t => {
  const left = await fixture(t);
  const right = await fixture(t);
  const tree = new ResponseTree();
  const list = new Response();
  const mount = async (fixture, label) => {
    const entry = await fixture.put('index.js');
    await fixture.handler('commands/res.js', label);
    await fixture.app.mount(createFileRouter(entry, { response: 'commands' }), {}, 'same');
    return entry;
  };
  const [a, b] = await Promise.all([mount(left, 'a'), mount(right, 'b')]);
  const check = (ctx, entry) =>
    ctx.app.run(() => {
      assert.deepEqual(
        list.value.map(item => item.input),
        [dirname(entry)]
      );
      assert.equal(tree.value.children.get('same').children.get('commands').files[0].input, dirname(entry));
    });
  check(left, a);
  check(right, b);
  await Promise.all([left, right].map(({ app }) => app.dispatch(app.events.groupMessage())));
  assert.deepEqual(left.calls, ['a']);
  assert.deepEqual(right.calls, ['b']);
  await left.app.unmount('same');
  assert.equal(
    left.app.run(() => tree.value.children.size),
    0
  );
  check(right, b);
  await right.app.dispatch(right.app.events.groupMessage({ userId: 'second' }));
  assert.deepEqual(right.calls, ['b', 'b']);
});

test('legacy push APIs and custom registration coexist across replacement', async t => {
  const { app, put, handler, calls } = await fixture(t);
  const entry = await put('index.js');
  await handler('legacy/mw.js', 'gate', 'return true');
  await handler('legacy/res.js', 'pushed');
  await handler('guards/mw.js', 'global');
  await handler('custom/res.js', 'registered');
  const instance = new ChildrenApp('mixed');
  const legacy = createFileRouter(entry, { response: 'legacy', middleware: 'guards' }).fileRouter('mixed');
  app.run(() => {
    instance.pushResponse(legacy.response);
    instance.pushResponseMiddleware(legacy.responseMiddleware);
    instance.pushMiddleware(legacy.middleware);
    instance.register(createFileRouter(entry, { response: 'custom' }));
    instance.on();
  });
  await app.dispatch(app.events.groupMessage());
  assert.deepEqual(calls, ['global', 'gate', 'pushed', 'registered']);
  calls.length = 0;
  app.run(() => {
    instance.register({});
    instance.on();
  });
  await app.dispatch(app.events.groupMessage({ userId: 'next' }));
  assert.deepEqual(calls, ['global', 'gate', 'pushed']);
});

test('nested scan order keeps legacy parent-first DFS and one directory gate', async t => {
  const { app, put, handler, calls } = await fixture(t);
  const entry = await put('index.js');
  await handler('commands/sub/res.js', 'sub');
  await handler('other/res.js', 'other');
  await handler('commands/mw.js', 'gate', 'return true');
  await handler('commands/res.js', 'parent');
  const config = createFileRouter(entry, { response: ['commands/sub', 'other', 'commands'] });
  assert.deepEqual(
    config.fileRouter('main').response.map(f => f.stateKey),
    ['main:commands:sub', 'main:other', 'main:commands']
  );
  await app.mount(config);
  for (const userId of ['cold', 'cached']) {
    calls.length = 0;
    await app.dispatch(app.events.groupMessage({ userId }));
    assert.deepEqual(calls, ['gate', 'parent', 'sub', 'other']);
  }
});

test('a nested gate can stop the entire file phase with next(true) on cold and cached paths', async t => {
  const { app, put, handler, calls } = await fixture(t);
  const entry = await put('index.js');
  await handler('response/a/mw.js', 'gate', 'next(true)');
  await handler('response/a/res.js', 'blocked');
  await handler('response/b/res.js', 'unreachable');
  await app.mount(createFileRouter(entry));
  for (const userId of ['cold', 'cached']) await app.dispatch(app.events.groupMessage({ userId }));
  assert.deepEqual(calls, ['gate', 'gate']);
});

test('legacy flat dispatcher skips a long cached run and consumes the first next flag', { timeout: 5000 }, async t => {
  const { createNextStep } = await import('../lib/application/runtime/event-processor-cycleFiles.js');
  const { app, put } = await fixture(t);
  const miss = { appName: 'flat', path: await put('flat/miss.js', "export default {select: 'other', current() { throw Error('unexpected'); }}") };
  const hit = { appName: 'flat', path: await put('flat/hit.js', "export default {select: 'message.create', current(_, next) { next(true, false, true); }}") };
  const files = [...Array(10000).fill(miss), hit];
  const flags = await new Promise(resolve => {
    const run = createNextStep(
      { MessageText: 'test' },
      'message.create',
      (...args) => resolve(args),
      files,
      (currents, next) => currents[0]({}, next)
    );
    app.run(run);
  });
  assert.deepEqual(flags, [false, true]);
});

for (const scenario of ['twice', 'hook', 'next-then-throw', 'async-repeat', 'continue-only']) {
  test('a file continuation cannot advance past a closed gate: ' + scenario, async t => {
    const { app, put, handler, calls, track } = await fixture(t);
    const entry = await put('index.js');
    const errors = [];
    await put(
      'response/res.js',
      `
      import { useEvent } from '${import.meta.resolve('alemonjs')}';
      import { calls } from '${track}';
      export default { select: 'message.create', async current(_, next) {
        calls.push('parent');
        if ('${scenario}' !== 'continue-only') next();
        if ('${scenario}' === 'async-repeat') await Promise.resolve();
        if (['next-then-throw', 'continue-only'].includes('${scenario}')) throw Error('fixture error');
        if ('${scenario}' === 'hook') useEvent()[1]();
        else next();
        return true;
      } };
    `
    );
    await handler('response/child/mw.js', 'gate', 'return false');
    await handler('response/child/res.js', 'unreachable');
    await app.mount(createFileRouter(entry), {
      onEventError({ error }) {
        errors.push(error.message);
        return 'continue';
      }
    });
    const throws = ['next-then-throw', 'continue-only'].includes(scenario);
    for (const userId of ['cold', 'cached']) {
      calls.length = 0;
      const run = app.dispatch(app.events.groupMessage({ userId }));
      if (throws) await assert.rejects(run, /fixture error/);
      else await run;
      assert.deepEqual(calls, ['parent', 'gate']);
    }
    assert.deepEqual(errors, throws ? ['fixture error', 'fixture error'] : []);
  });
}

test('return true hands off to the next array member and retires the previous next', async t => {
  const { app, put, handler, calls, track } = await fixture(t);
  const entry = await put('index.js');
  await put(
    'response/res.js',
    `
    import { calls } from '${track}';
    let stale;
    export default { select: 'message.create', current: [
      (_, next) => { stale = next; return true; },
      () => { calls.push('stop'); stale(); return false; }
    ] };
  `
  );
  await handler('response/child/res.js', 'unreachable');
  await app.mount(createFileRouter(entry));
  await app.dispatch(app.events.groupMessage());
  assert.deepEqual(calls, ['stop']);
});

test('subscription reactivation remains distinct from advancing and preserves the first flags', async t => {
  const { app } = await fixture(t);
  const calls = [];
  app.run(() => {
    const list = getSubscribeList('create', 'message.create');
    list.append({
      id: 'observer',
      status: 'active',
      keys: {},
      selects: ['message.create'],
      choose: 'create',
      current(_, next) {
        next();
        assert.deepEqual(calls, []);
        next(true, true, false, true);
        next(true, true, true);
      }
    });
    expendSubscribe(app.events.groupMessage(), 'message.create', (...flags) => calls.push(flags), 'create');
  });
  assert.deepEqual(calls, [[false, true]]);
});

test('route next and exception continuation cannot skip a later stopping route', async t => {
  const { app, calls } = await fixture(t);
  await app.mount(
    {
      responseRouter: {
        current: [
          {
            handler: async () => (_, next) => {
              calls.push('first');
              next();
              throw Error('route error');
            }
          },
          {
            handler: async () => () => {
              calls.push('stop');
            }
          },
          {
            handler: async () => () => {
              calls.push('unexpected');
            }
          }
        ]
      }
    },
    { onEventError: () => 'continue' }
  );
  await assert.rejects(app.dispatch(app.events.groupMessage()), /route error/);
  assert.deepEqual(calls, ['first', 'stop']);
});

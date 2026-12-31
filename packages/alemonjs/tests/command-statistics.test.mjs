import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { Router, shutdownLogger } from 'alemonjs';
import { createTestApp } from 'alemonjs/testing';
after(() => shutdownLogger());

test('declared DSL command is observed once without arguments, unrelated messages and catalog reads are ignored', async t => {
  const app = createTestApp({ config: { apps: { main: { command: { prefix: '/' } } } } });
  t.after(() => app.dispose());
  const router = Router.create({ events: ['message.create'] });
  let ran = 0;
  const records = [];
  router.use('统计', () => () => {
    ran++;
  });
  await app.mount(
    { responseRouter: router.define },
    {
      onCommandFinished: record => {
        records.push(record);
      }
    },
    'main'
  );
  router.inspect();
  await app.dispatch(app.events.groupMessage({ text: 'hello' }));
  assert.deepEqual(records, []);
  await app.clock.advance(1000);
  await app.dispatch(app.events.groupMessage({ text: '/统计 private-argument' }));
  assert.equal(ran, 1);
  assert.deepEqual(
    records.map(r => [r.kind, r.command, r.outcome]),
    [['dsl', '统计', 'completed']]
  );
  assert.doesNotMatch(JSON.stringify(records), /private-argument/);
});

test('validation failures and handler errors do not count as successful executions', async t => {
  const app = createTestApp({ config: { apps: { main: { command: { prefix: '/' } } } } });
  t.after(() => app.dispose());
  const router = Router.create({ events: ['message.create'] });
  const records = [];
  router.use({ path: '验证', schema: { usage: '验证 <参数>', args: [{ name: '参数', rules: [{ required: true }] }] } }, () => () => {});
  router.use('失败', () => () => {
    throw Error('fixture-failure');
  });
  await app.mount(
    { responseRouter: router.define },
    {
      onCommandFinished: record => {
        records.push(record);
      }
    },
    'main'
  );
  for (const text of ['/验证', '/失败 private-argument']) {
    await app.clock.advance(1000);
    const result = app.dispatch(app.events.groupMessage({ text }));
    if (text.startsWith('/失败')) await assert.rejects(result, /fixture-failure/);
    else await result;
  }
  assert.deepEqual(
    records.map(r => [r.command, r.outcome]),
    [
      ['验证', 'invalid'],
      ['失败', 'failed']
    ]
  );
  assert.doesNotMatch(JSON.stringify(records), /private-argument|fixture-failure/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = mkdtempSync(join(tmpdir(), 'alemon-outgoing-'));
process.env.CFG_PATH = join(root, 'test.yaml');
writeFileSync(process.env.CFG_PATH, 'apps: []\n');
const previous = process.cwd();
process.chdir(root);
test.after(() => {
  process.chdir(previous);
  rmSync(root, { recursive: true, force: true });
});
const { ResultCode, useMessage, useSocial, observeSentMessages } = await import('../lib/index.js');
const { runtimeScope } = await import('../lib/common/runtime-scope.js');
const { withAppContext } = await import('../lib/application/runtime/app-context.js');
const { sendAction } = await import('../lib/application/runtime/cbp/processor/actions.js');
import { setTimeout as delay } from 'node:timers/promises';

const event = {
  name: 'message.create',
  Platform: 'onebot',
  BotId: '42',
  UserId: '7',
  ChannelId: '55',
  GuildId: '55',
  SpaceId: 'GROUP:55',
  MessageId: 'incoming'
};
const text = value => [{ type: 'Text', value }];
const scope = action => ({ resources: new Map(), action, now: Date.now });
test('插件回复、主动、定时及文件发送按实际目标和平台回执通知，隔离异常和测试实例', async () => {
  const seen = [];
  let n = 0;
  const runtime = scope(async () => [{ code: ResultCode.Ok, data: { message_id: ++n } }]);
  await runtimeScope.run(runtime, async () => {
    const dispose = observeSentMessages(m => {
      seen.push(m);
    });
    await withAppContext('demo-plugin', async () => {
      await useMessage(event)[0].send({ format: text('回复') });
      await useMessage(event)[0].send({ format: text('转私聊'), target: { scope: 'c2c', targetId: '7', BotId: '42' } });
      await useSocial(event)[0].sendText({ scope: 'group', id: '56' }, '主动');
      await delay(1);
      await useSocial({ Platform: 'onebot', BotId: '42' })[0].sendText({ scope: 'user', id: '8' }, '定时');
      await sendAction({ action: 'file.send.channel', payload: { event, ChannelId: '99', params: { file: '/private/secret.pdf' } } });
    });
    assert.deepEqual(
      seen.map(m => [m.destination.scope, m.destination.id, m.text, m.messageId]),
      [
        ['group', '55', '回复', '1'],
        ['user', '7', '转私聊', '2'],
        ['group', '56', '主动', '3'],
        ['user', '8', '定时', '4'],
        ['group', '99', '', '5']
      ]
    );
    assert.ok(seen.every(m => m.app === 'demo-plugin' && m.platform === 'onebot' && m.botId === '42'));
    assert.equal(seen[4].media[0].Type, 'file');
    assert.ok(!JSON.stringify(seen).includes('secret.pdf'));
    assert.equal(new Set(seen.map(m => m.requestId)).size, 5);
    await runtimeScope.run(scope(runtime.action), () => useSocial(event)[0].sendText({ scope: 'user', id: '9' }, 'isolated'));
    dispose();
    await useSocial(event)[0].sendText({ scope: 'user', id: '9' }, 'disposed');
    assert.equal(seen.length, 5);
  });
});
test('失败、空回执、非发送行为不触发，重复文本按独立请求保留', async () => {
  const seen = [];
  const replies = [
    [],
    [{ code: ResultCode.Fail, data: { id: 'bad' } }],
    [{ code: ResultCode.Ok, data: false }],
    [{ code: ResultCode.Ok, data: true }],
    [{ code: ResultCode.Ok, data: true }],
    [
      { code: ResultCode.Ok, data: { id: '1' } },
      { code: ResultCode.Ok, data: { id: '2' } }
    ]
  ];
  await runtimeScope.run(
    scope(async () => replies.shift()),
    async () => {
      observeSentMessages(m => {
        seen.push(m);
      });
      for (let i = 0; i < 6; i++) await useSocial(event)[0].sendText({ scope: 'group', id: '55' }, '重复');
      assert.equal(seen.length, 3);
      assert.notEqual(seen[0].requestId, seen[1].requestId);
      assert.deepEqual(seen[2].receiptIds, ['1', '2']);
    }
  );
});

test('旧主动接口仅在发送账号唯一时记录，停用后取消订阅，异步订阅异常不影响发送', async () => {
  const { observeConnection } = await import('../lib/application/runtime/console/connections.js');
  const { setDirectSend } = await import('../lib/application/runtime/cbp/processor/transport.js');
  const { actionRequestResolves, actionRequestTimeouts } = await import('../lib/application/runtime/cbp/processor/request-registry.js');
  const { MessageDirect } = await import('../lib/index.js');
  const seen = [];
  const stop = observeSentMessages(m => {
    seen.push(m);
  });
  const detach = observeSentMessages(async () => {
    throw Error('observer');
  });
  const direct = MessageDirect.create();
  const ids = [];
  setDirectSend(packet => {
    const id = packet.id;
    ids.push(id);
    queueMicrotask(() => {
      const resolve = actionRequestResolves.get(id);
      actionRequestResolves.delete(id);
      clearTimeout(actionRequestTimeouts.get(id));
      actionRequestTimeouts.delete(id);
      resolve([{ code: ResultCode.Ok, data: { data: { message_id: ids.length } } }]);
    });
    return true;
  });
  try {
    observeConnection(event);
    const send = BotId => direct.sendToUser({ OpenID: '22', format: text('定时私聊'), BotId });
    await send();
    assert.equal(seen[0].requestId, ids[0]);
    assert.equal(seen[0].messageId, '1');
    detach();
    observeConnection({ ...event, BotId: '43' });
    await send();
    assert.equal(seen.length, 1);
    await send('43');
    assert.equal(seen[1].botId, '43');
    assert.equal(seen[1].destination.id, '22');
    stop();
    await send('42');
    assert.equal(seen.length, 2);
  } finally {
    stop();
    detach();
    setDirectSend(null);
  }
});

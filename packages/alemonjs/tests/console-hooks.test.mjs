import assert from 'node:assert/strict';
import test from 'node:test';
import { FormatEvent, useSocial, useGuildDirectory, useRuntimeStatus, useMessage, useMember, useGuild, useConnection, ResultCode } from '../lib/index.js';
import { runtimeScope } from '../lib/common/runtime-scope.js';

const ctx = { Platform: 'onebot', BotId: '42', GuildId: '17', ChannelId: '17', MessageId: '9' };
function mock(data, fn) {
  const calls = [];
  return runtimeScope.run(
    {
      resources: new Map(),
      now: Date.now,
      async action({ action, payload }) {
        calls.push({ action, payload });
        return [{ code: ResultCode.Ok, data: data[action] }];
      }
    },
    () => fn(calls)
  );
}
test('运行快照只暴露任务汇总与应用名称和状态', () => {
  const s = useRuntimeStatus();
  assert.ok(s.version && s.rss > 0);
  assert.deepEqual(Object.keys(s.schedules).sort(), ['active', 'running', 'total', 'withFailures']);
  assert.ok(s.apps.every(app => Object.keys(app).length === 2));
});
test('成员禁言区分未知、未禁言和平台截止时间', async () => {
  for (const [fields, expected] of [
    [{}, null],
    [{ shut_up_timestamp: 0 }, 0],
    [{ shutup_time: '1893456000' }, 1893456000000],
    [{ muted_until: 1893456000000 }, 1893456000000],
    [{ communication_disabled_until: '2030-01-01T00:00:00Z' }, 1893456000000],
    [{ mute_end_time: -1 }, null],
    [{ muted_until: true }, null]
  ]) {
    await mock({ 'member.info': { user_id: '7', group_id: '17', ...fields } }, async () => {
      const r = await useMember(ctx)[0].profile({ userId: '7' });
      assert.equal(r.data.mutedUntil, expected);
    });
  }
});
test('账号身份必须匹配，管理员角色不等于获得全部权限', async () => {
  for (const [group_id, user_id, verified] of [
    ['17', '42', true],
    ['18', '42', false],
    ['17', '43', false],
    ['17', undefined, false]
  ]) {
    await mock({ 'member.info': { group_id, user_id, role: 'admin' } }, async calls => {
      const r = await useGuild(ctx)[0].botAccess();
      assert.equal(r.verified, verified);
      assert.equal(r.role, verified ? 'admin' : 'unknown');
      assert.deepEqual(r.permissions, []);
      assert.equal(calls[0].payload.params.userId, '42');
    });
  }
  await mock({}, async calls => {
    assert.equal((await useGuild({ ...ctx, Target: { BotId: '9', scope: 'group', targetId: '17' } })[0].botAccess()).verified, false);
    assert.equal(calls.length, 0);
  });
});
test('引用不回退到触发消息，查询携带原会话', async () => {
  const event = FormatEvent.create('message.create').addMessage({ MessageId: '9', ReplyId: '7', ReplyUserId: '53' }).value;
  assert.deepEqual(useMessage({ ...ctx, ...event })[0].replyReference(), { messageId: '7', userId: '53' });
  for (const ReplyId of [undefined, '', '0', '9', 'null', {}, '7\n8']) assert.equal(useMessage({ ...ctx, ReplyId })[0].replyReference(), null);
  await mock({}, async calls => {
    await useMessage(ctx)[0].get({ messageId: '7' });
    assert.equal(calls[0].payload.ChannelId, '17');
    assert.equal(calls[0].payload.MessageId, '7');
  });
});
test('连接汇总只提供在线账号实测心跳延迟，不回传凭据或错误', async () => {
  await mock(
    {
      'connection.status': {
        Platform: 'qq-bot',
        bots: [
          { BotId: '42', state: 'ready', heartbeatRttMs: 15, lastError: 'private' },
          { BotId: '43', state: 'offline', heartbeatRttMs: 9 }
        ]
      }
    },
    async () => {
      assert.deepEqual(await useConnection({})[0].accounts(), [
        { platform: 'qq-bot', botId: '42', ready: true, heartbeatRttMs: 15 },
        { platform: 'qq-bot', botId: '43', ready: false }
      ]);
    }
  );
});

test('群成员列表保留入群时间，拒绝跨群的分页或条目', async () => {
  const row = { user_id: 5, group_id: 17, join_time: 1700000000 };
  await mock({ 'member.list': [row] }, async () => {
    const basic = await useGuildDirectory(ctx)[0].members();
    assert.deepEqual(Object.keys(basic.data.items[0]).sort(), ['id', 'name']);
    const r = await useGuildDirectory(ctx)[0].members({ includeDetails: true });
    assert.equal(r.data.items[0].joinedAt, 1700000000000);
    assert.equal((await useSocial(ctx)[0].members('17')).rows[0].joinedAt, 1700000000000);
  });
  for (const data of [[{ ...row, group_id: 18 }], { GuildId: '18', Items: [row] }]) {
    await mock({ 'member.list': data }, async () => assert.rejects(useSocial(ctx)[0].members('17'), /归属/));
  }
});

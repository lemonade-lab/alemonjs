import test from 'node:test';
import assert from 'node:assert/strict';
import {
  useGuild,
  useMember,
  useGuildDirectory,
  useRequest,
  guildRequestDetails,
  guildMemberSubjects,
  contactRows,
  useChannel,
  ResultCode
} from '../lib/index.js';
import { runtimeScope } from '../lib/common/runtime-scope.js';

const event = Platform => ({ Platform, BotId: '42', GuildId: '123', UserId: '22' });
function run(fn, data = {}) {
  const calls = [];
  return runtimeScope.run(
    {
      resources: new Map(),
      now: Date.now,
      async action({ action, payload }) {
        calls.push({ action, payload });
        return [{ code: ResultCode.Ok, data: data[action] ?? true }];
      }
    },
    () => fn(calls)
  );
}
test('申请审批不依赖伪造的事件原文', () =>
  run(async calls => {
    for (const platform of ['milky', 'douyin', 'icqq']) {
      await useRequest(event(platform))[0].guild({ guildId: '123', flag: '456', filtered: false, subType: 'add', approve: false, reason: 'reason' });
      const { params, event: source } = calls.at(-1).payload;
      assert.equal(params.guildId, '123');
      assert.equal(params.flag, '456');
      assert.equal(params.reason, platform === 'douyin' ? '' : 'reason');
      assert.ok(!source.value?.data);
    }
    assert.equal(guildRequestDetails({ value: { sub_type: 'invite' } }), undefined);
    assert.equal(guildRequestDetails({ value: { data: { is_filtered: true } } }).filtered, true);
  }));
test('明确区分语音开关、文字频道和全员禁言', () =>
  run(async calls => {
    for (const enable of [true, false]) {
      await useMember(event('kook'))[0].voiceMute({ guildId: '123', userId: '22', enable });
      assert.equal(calls.at(-1).action, 'member.voice.mute');
      assert.equal(calls.at(-1).payload.params.enable, enable);
      await useGuild(event('telegram'))[0].mute({ guildId: '123', enable });
      assert.equal(calls.at(-1).payload.params.enable, enable);
    }
    for (const platform of ['discord', 'kook']) {
      await useChannel(event(platform))[0].createText({ guildId: '123', name: '频道' });
      assert.equal(calls.at(-1).payload.params.type, platform === 'discord' ? '0' : '1');
    }
    assert.equal((await useGuild(event('telegram'))[0].capabilities()).muteAll, false);
  }));
test('拒绝跨群资料和不安全的列表标识', () =>
  run(
    async () => {
      assert.notEqual((await useGuildDirectory(event('discord'))[0].channels()).code, ResultCode.Ok);
      assert.notEqual((await useMember(event('onebot'))[0].profile({ guildId: '123', userId: '22' })).code, ResultCode.Ok);
      assert.throws(() => contactRows([{ user_id: Number.MAX_SAFE_INTEGER + 1 }], 'members'));
      const list = guildMemberSubjects({ ...event('telegram'), name: 'member.add', value: { new_chat_members: [{ id: 11 }, { id: 22 }] } });
      assert.deepEqual(
        list.map(e => e.UserId),
        ['11', '22']
      );
    },
    { 'channel.list': [{ id: '77', guild_id: '999' }], 'member.info': { group_id: '999', user_id: '22' } }
  ));

test('服务器和 QQ 频道管理要求可验证的成员与服务器身份', async () => {
  for (const platform of ['discord', 'kook', 'qq-bot']) {
    const ctx = { ...event(platform), SpaceId: 'GUILD:123' };
    for (const [guild, member] of [
      [{ owner_id: '33' }, {}],
      [{ guild_id: '999', owner_id: '33' }, { user: { id: '888' } }],
      [{ id: '123', owner_id: Number.MAX_SAFE_INTEGER + 1 }, { user: { id: ['22'] } }]
    ]) {
      await run(
        async () => {
          assert.notEqual((await useGuildDirectory(ctx)[0].info()).code, ResultCode.Ok);
          assert.notEqual((await useMember(ctx)[0].profile({ userId: '22' })).code, ResultCode.Ok);
        },
        { 'guild.info': guild, 'member.info': member }
      );
    }
    await run(
      async () => {
        assert.equal((await useGuildDirectory(ctx)[0].info()).data.ownerId, '33');
        assert.equal((await useMember(ctx)[0].profile({ userId: '22' })).data.isBot, true);
      },
      { 'guild.info': { id: '123', master_id: '33' }, 'member.info': { user: { id: '22', bot: true } } }
    );
  }
});

test('群目录拒绝空群号和空频道号，保留数值零', async () => {
  await run(async calls => {
    const directory = useGuildDirectory({ ...event('discord'), GuildId: '' })[0];
    assert.equal((await directory.channels()).code, ResultCode.Fail);
    assert.equal(calls.length, 0);
  }, { 'channel.list': [] });

  for (const id of ['', ' ', 0]) {
    await run(async () => {
      const result = await useGuildDirectory(event('discord'))[0].channels();
      assert.equal(result.code, id === 0 ? ResultCode.Ok : ResultCode.Fail);
      if (id === 0) assert.equal(result.data.items[0].id, '0');
    }, { 'channel.list': [{ id, guild_id: '123' }] });
  }
});

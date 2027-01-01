import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = mkdtempSync(join(tmpdir(), 'alemon-social-'));
process.env.CFG_PATH = join(root, 'test.yaml');
writeFileSync(process.env.CFG_PATH, 'apps: []\n');
import assert from 'node:assert/strict';
import { socialCapabilities, socialPlatforms, useSocial, useConnection, socialTarget, ResultCode } from '../lib/index.js';
import { runtimeScope } from '../lib/common/runtime-scope.js';
const mock = (action, fn) => runtimeScope.run({ resources: new Map(), now: Date.now, action }, fn);
const hook = Platform => useSocial({ Platform, BotId: '42' })[0];
const ok = data => [{ code: ResultCode.Ok, data }];

test('能力表区分好友、工作区、关注者和只能回复的适配器', () => {
  assert.equal(new Set(socialPlatforms).size, 29);
  for (const [name, count] of Object.entries({ friends: 10, groups: 17, members: 15, sendUser: 28, sendGroup: 23 })) {
    assert.equal(socialPlatforms.filter(x => socialCapabilities(x)[name]).length, count, name);
  }
  assert.equal(socialCapabilities('line').friendKind, 'followers');
  assert.equal(socialCapabilities('slack').friendKind, 'directory');
  assert.equal(socialCapabilities('wechat').members, true);
  assert.deepEqual(socialCapabilities('douyinbot').features, []);
  assert.throws(() => socialTarget('discord', '42', { scope: 'group', id: 'guild' }));
  assert.throws(() => socialTarget('telegram', '42', { scope: 'group', id: '123' }));
  assert.throws(() => socialTarget('irc', '42', { scope: 'group', id: '#a,#b' }));
  assert.throws(() => socialTarget('heybox', '42', { scope: 'channel', id: '111' }));
});
test('明确路由账号和目标，未确认或部分失败不得报告成功', async () => {
  const calls = [];
  await mock(
    async data => {
      calls.push(data);
      return ok(true);
    },
    async () => {
      for (const platform of socialPlatforms) {
        const c = socialCapabilities(platform);
        for (const user of [true, false]) {
          const supported = user ? c.sendUser : c.sendGroup;
          const channel = !user && ['discord', 'kook', 'heybox'].includes(platform);
          const target = {
            scope: user ? 'user' : channel ? 'channel' : 'group',
            id: platform === 'irc' ? (user ? 'alice' : '#test') : platform === 'telegram' && !user ? '-123' : '123',
            ...(channel ? { guildId: '900' } : {})
          };
          if (!supported) {
            await assert.rejects(async () => hook(platform).sendText(target, 'test'));
            continue;
          }
          const result = await hook(platform).sendText(target, 'test');
          assert.equal(result.code, ResultCode.Ok, platform);
          const { action, payload } = calls.at(-1);
          assert.equal(payload.BotId, '42');
          assert.equal(payload.event.Platform, platform);
          assert.equal(action, platform === 'qq-bot' ? 'message.send.target' : user ? 'message.send.user' : 'message.send.channel');
          assert.equal(payload[user ? 'UserId' : 'ChannelId'], target.id);
          assert.equal(payload.target.targetId, target.id);
          if (channel) assert.equal(payload.GuildId, '900');
        }
      }
      await hook('qq-bot').sendText({ scope: 'channel', id: '567' }, 'test');
      assert.equal(calls.at(-1).payload.target.scope, 'channel');
    }
  );
  for (const response of [[], ok(false), [...ok({}), { code: 4000 }]]) {
    await mock(
      async () => response,
      async () => assert.notEqual((await hook('telegram').sendText({ scope: 'user', id: '123' }, 'test')).code, ResultCode.Ok)
    );
  }
});
test('聚合多账号状态，保留分页并拒绝重复游标', async () => {
  await mock(
    async ({ action, payload }) => {
      if (action === 'connection.status')
        return [...ok({ Platform: 'slack', bots: [{ id: 'a' }], state: 'ready' }), ...ok({ Platform: 'wechat', bots: [{ BotId: 'b', state: 'ready' }] })];
      if (action === 'member.list') return ok({ Items: [{ UserId: payload.params.After ? '2' : '1' }], NextCursor: payload.params.After ? '' : 'x' });
      return ok({ items: [{ id: '1' }], next: 'repeated' });
    },
    async () => {
      assert.deepEqual(
        (await useConnection({})[0].accounts()).map(x => [x.botId, x.ready]),
        [
          ['a', true],
          ['b', true]
        ]
      );
      await assert.rejects(hook('slack').directory('friends'), /游标/);
      assert.deepEqual(
        (await hook('slack').members('group')).rows.map(x => x.id),
        ['1', '2']
      );
    }
  );
});

test.after(async () => {
  const { getConfig, shutdownLogger } = await import('../lib/index.js');
  getConfig().dispose();
  await shutdownLogger();
  rmSync(root, { recursive: true, force: true });
});
test('公开 Hook 通过真实 Slack 与 LINE 驱动调用模拟 SDK', async () => {
  const [{ createDriver: slack }, { createDriver: line }] = await Promise.all([import('../../slack/lib/driver.js'), import('../../line/lib/driver.js')]);
  const deliveries = [];
  class App {
    event() {}
    action() {}
    client = {
      users: {
        list: async ({ cursor }) => ({
          members: [
            { id: cursor ? 'U2' : 'U1', name: '员工' },
            { id: 'deleted', deleted: true }
          ],
          response_metadata: { next_cursor: cursor ? '' : 'page2' }
        })
      },
      conversations: {
        list: async () => ({
          channels: [
            { id: 'C1', name: '群聊', is_member: true },
            { id: 'C2', is_member: false }
          ]
        }),
        open: async ({ users }) => ({ channel: { id: 'D' + users } })
      },
      chat: {
        postMessage: async p => {
          deliveries.push(p.channel);
          return { ok: true, ts: '1' };
        }
      }
    };
  }
  class MessagingApiClient {
    async getFollowers() {
      return { userIds: ['U3'] };
    }
    async pushMessage(p) {
      deliveries.push(p.to);
      return { sentMessages: [{ id: '3' }] };
    }
  }
  const drivers = {
    slack: slack({ config: { bot_token: 'test', app_token: 'test' } }, { App }),
    line: line({ config: { channel_access_token: 'test', channel_secret: 'test' } }, { messagingApi: { MessagingApiClient } })
  };
  await mock(
    async ({ action, payload }) => ok(await drivers[payload.event.Platform].actions[action](payload)),
    async () => {
      assert.deepEqual(
        (await hook('slack').directory('friends')).rows.map(x => x.id),
        ['U1', 'U2']
      );
      assert.deepEqual(
        (await hook('slack').directory('groups')).rows.map(x => x.id),
        ['C1']
      );
      assert.deepEqual(
        (await hook('line').directory('friends')).rows.map(x => x.id),
        ['U3']
      );
      for (const [platform, scope, id] of [
        ['slack', 'user', 'U1'],
        ['slack', 'group', 'C1'],
        ['line', 'user', 'U3']
      ]) {
        assert.equal((await hook(platform).sendText({ scope, id }, 'hello')).code, ResultCode.Ok, platform);
      }
      assert.deepEqual(deliveries, ['DU1', 'C1', 'U3']);
    }
  );
});

test('频道目录只返回可发送的文字频道', async () => {
  const { useGuildDirectory } = await import('../lib/index.js');
  await mock(
    async ({ action }) => {
      assert.equal(action, 'channel.list');
      return ok([
        { guild_id: 'g1', id: 'c1', name: '公告', type: 0 },
        { guild_id: 'g1', id: 'v1', name: '语音', type: 2 }
      ]);
    },
    async () => {
      const result = await useGuildDirectory({ Platform: 'discord', BotId: 'd1', GuildId: 'g1' })[0].channels();
      assert.deepEqual(
        result.data.items.filter(x => x.text).map(x => x.id),
        ['c1']
      );
    }
  );
});

test('social requests separate invitations from join requests and preserve filtered friend routing', async () => {
  const { socialRequestDetails, useRequest } = await import('../lib/index.js');
  const event = {
    Platform: 'milky',
    BotId: '42',
    name: 'private.guild.add',
    tag: 'milky.group_invitation',
    value: { data: { invitation_seq: 7, group_id: 19 } }
  };
  const invitation = socialRequestDetails(event);
  assert.equal(invitation.groupId, '19');
  assert.equal(invitation.flag, '7');
  assert.equal(socialRequestDetails({ ...event, tag: 'milky.group_invited_join_request' }), undefined);
  assert.equal(socialRequestDetails({ name: 'private.guild.add', Platform: 'onebot', value: { flag: 'a', sub_type: 'add' } }), undefined);
  assert.equal(socialRequestDetails({ name: 'private.guild.add', Platform: 'icqq', value: { flag: 'a', sub_type: 'invite' } }).kind, 'invitation');
  const calls = [];
  await mock(
    async ({ action, payload }) => {
      calls.push([action, payload.BotId, payload.params]);
      return [{ code: ResultCode.Ok, data: true }];
    },
    async () => {
      const hook = useRequest({ Platform: 'milky', BotId: '42' })[0];
      await hook.invitation({ flag: invitation.flag, guildId: invitation.groupId, approve: true });
      await hook.friend({ flag: 'a', approve: false, filtered: true });
      await useRequest({ Platform: 'onebot', BotId: '14' })[0].invitation({ flag: 'b', guildId: '17', approve: false });
    }
  );
  assert.equal(calls[0][0], 'request.guild.invitation');
  assert.equal(calls[1][2].filtered, true);
  assert.equal(calls[2][2].subType, 'invite');
});

test('最近会话按各平台支持范围产生可复用目标，私聊与群聊严格分离', async () => {
  const { socialConversation } = await import('../lib/index.js');
  const users = [
    'onebot',
    'milky',
    'icqq',
    'douyin',
    'wechat',
    'discord',
    'kook',
    'qq-bot',
    'slack',
    'mattermost',
    'zulip',
    'google-chat',
    'feishu',
    'heybox',
    'dingtalk',
    'irc',
    'line',
    'teams',
    'telegram',
    'twitch',
    'wecom',
    'bubble',
    'instagram',
    'messenger',
    'wechat-official',
    'wechat-kf',
    'whatsapp',
    'wechat-clawbot'
  ];
  const groups = [...users.slice(0, 22), 'matrix'];
  for (const Platform of new Set([...users, ...groups, 'douyinbot'])) {
    const base = { Platform, BotId: '42', UserId: '73' };
    const dm = socialConversation({
      ...base,
      name: 'private.message.create',
      OpenId: Platform === 'irc' ? 'nickname' : Platform === 'qq-bot' ? 'C2C:73' : '73'
    });
    assert.deepEqual(dm, users.includes(Platform) ? { scope: 'user', id: Platform === 'irc' ? 'nickname' : '73' } : undefined, Platform);
    const id = Platform === 'telegram' ? '-101' : Platform === 'irc' ? '#dev' : '101';
    const room = socialConversation({
      ...base,
      name: 'message.create',
      ChannelId: id,
      GuildId: '98',
      SpaceId: 'GROUP:' + id,
      value: { display_recipient: 'dev', subject: 'release' }
    });
    assert.deepEqual(
      room,
      !groups.includes(Platform)
        ? undefined
        : ['discord', 'kook', 'heybox'].includes(Platform)
        ? { scope: 'channel', id, guildId: '98' }
        : Platform === 'zulip'
        ? { scope: 'group', id: 'dev', topic: 'release' }
        : { scope: 'group', id },
      Platform
    );
  }
});

test('OneBot 12 账号路由声明、过期快照和重复适配器隔离', async () => {
  const { connectionSnapshot } = await import('../lib/panel.js');
  const status = bots => ({ Platform: 'onebot', bots });
  const bot = BotId => ({ BotId, state: 'ready', canRouteByBotId: true });
  let results = ok(status([bot('qq:1'), bot('chat:bot:2')]));
  await mock(
    async () => results,
    async () => {
      const accounts = () => useConnection({})[0].accounts();
      const list = async () => (await connectionSnapshot(true)).filter(x => x.Platform === 'onebot');
      assert.ok((await accounts()).every(x => x.canRouteByBotId && x.ready));
      assert.equal((await list()).filter(x => x.canRouteByBotId).length, 2);
      results = ok(status([bot('qq:1')]));
      const missing = (await list()).find(x => x.BotId === 'chat:bot:2');
      assert.equal(missing.state, 'offline');
      assert.equal(missing.canRouteByBotId, false);
      results = [];
      assert.ok((await list()).every(x => x.state === 'offline'));
      results = [...ok(status([bot('qq:1')])), ...ok(status([]))];
      assert.ok((await accounts()).every(x => !x.ready));
      results.push(...ok(status([bot('qq:1')])));
      assert.ok((await accounts()).every(x => !x.ready && !x.canRouteByBotId));
      assert.ok((await list()).every(x => x.state === 'offline'));
      results = ok({ selfId: '123', apiBaseUrl: 'mock', state: 'offline' });
      assert.deepEqual(await accounts(), [{ platform: 'milky', botId: '123', ready: false }]);
      results.push(...ok({ selfId: '123', apiBaseUrl: 'mock2', state: 'ready' }));
      assert.ok((await accounts()).every(x => !x.ready));
      assert.equal((await connectionSnapshot(true)).find(x => x.Platform === 'milky').state, 'offline');
    }
  );
});

test('缺失、截断、重复与完整空名单分别处理，前页总数不能在末页丢失', async () => {
  let data;
  await mock(
    async () => ok(data),
    async () => {
      const api = hook('onebot');
      data = null;
      await assert.rejects(api.members('123'), /成员查询失败/);
      await assert.rejects(api.directory('friends'), /列表格式/);
      data = { Items: [], Total: 0 };
      assert.equal((await api.members('123')).partial, false);
      assert.equal((await api.directory('friends')).partial, false);
      for (data of [{ Items: [], HasMore: true }, { data: { items: [], total: 1 } }, { Items: [], NextCursor: 'next' }, [{ id: '1' }, { id: '1' }]]) {
        assert.equal((await api.directory('friends')).partial, true);
        assert.equal((await api.directory('groups')).partial, true);
      }
    }
  );
  const pages = [{ Items: [{ UserId: '1' }], Total: 3, NextCursor: 'b' }, { Items: [{ UserId: '2' }] }];
  await mock(
    async () => ok(pages.shift()),
    async () => assert.equal((await hook('qq-bot').members('123')).partial, true)
  );
});

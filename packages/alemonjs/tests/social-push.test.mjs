import test from 'node:test';
import assert from 'node:assert/strict';
import { useSocial, ResultCode, getConfig, shutdownLogger } from '../lib/index.js';
import { runtimeScope } from '../lib/common/runtime-scope.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root = mkdtempSync(join(tmpdir(), 'push-hook-'));
process.env.CFG_PATH = join(root, 'test.yaml');
writeFileSync(process.env.CFG_PATH, 'apps: []\n');
test.after(async () => {
  getConfig().dispose();
  await shutdownLogger();
  rmSync(root, { recursive: true, force: true });
});

test('结构化推送按平台拆分图文按钮，未确认时停止后续气泡', async () => {
  const calls = [];
  await runtimeScope.run(
    {
      resources: new Map(),
      now: Date.now,
      action: async ({ action, payload }) => {
        if (!action.startsWith('message.send')) return [{ code: ResultCode.Ok, data: true }];
        calls.push(payload.params.format);
        return [{ code: ResultCode.Ok, data: calls.length === 1 }];
      }
    },
    async () => {
      const api = useSocial({ Platform: 'telegram', BotId: '42' })[0];
      const result = await api.sendBlocks({ scope: 'group', id: '-123' }, [
        { type: 'image', image: 'https://example.org/a.jpg' },
        { type: 'text', text: 'hi {{target.id}}' },
        { type: 'buttons', items: [{ label: '查看', kind: 'link', value: 'https://example.org/help' }] },
        { type: 'image', image: 'https://example.org/b.jpg' },
        { type: 'text', text: 'end', newBubble: true }
      ]);
      assert.equal(result.code, ResultCode.Fail);
      assert.deepEqual(result.data, { confirmed: 1, total: 3 });
      assert.equal(calls.length, 2);
      assert.ok(calls.flat().some(x => x.value === 'hi -123'));
      await assert.rejects(api.prepare({ scope: 'user', id: '8' }, [{ type: 'mention', userId: '8' }]));
    }
  );
});

test('全部内置适配器按私信、群、频道区分能力，包含仅回复平台', async () => {
  const { socialPlatforms, checkPushFormats } = await import('../lib/index.js');
  await runtimeScope.run(
    {
      resources: new Map(),
      now: Date.now,
      action: async () => [
        {
          code: ResultCode.Ok,
          data: { usages: {}, combinations: { markdown: { buttonGroup: true }, buttonGroup: { placement: 'markdown' } } }
        }
      ]
    },
    async () => {
      const caps = (Platform, scope = 'user') => useSocial({ Platform, BotId: '42' })[0].pushFormats(scope);
      for (const p of [...socialPlatforms, 'douyinbot'])
        for (const scope of ['user', 'group', 'channel']) {
          const c = await caps(p, scope);
          assert.equal(c.types.includes('text'), c.supported);
          assert.equal(c.types.includes('buttons'), c.buttons !== 'none');
          if (scope === 'user') assert.ok(!c.types.includes('mention'));
        }
      assert.equal((await caps('qq-bot', 'group')).buttons, 'both');
      assert.equal((await caps('whatsapp')).buttons, 'command');
      assert.equal((await caps('discord', 'channel')).types.includes('select'), true);
      assert.equal((await caps('discord', 'group')).supported, false);
      assert.equal((await caps('irc')).image, 'link');
      const line = await caps('line');
      assert.equal(line.image, 'https');
      assert.throws(() => checkPushFormats(line, [{ type: 'image', image: 'http://example.org/1.jpg' }]));
      const api = useSocial({ Platform: 'telegram', BotId: '42' })[0];
      const parts = await api.prepare({ scope: 'user', id: '9' }, [
        {
          type: 'markdown',
          items: [
            { kind: 'image', url: 'https://example.org/a.png' },
            { kind: 'text', text: '通知' }
          ]
        },
        { type: 'buttons', items: [{ kind: 'command', label: '查看', value: 'help' }] }
      ]);
      assert.equal(parts.length, 1);
      assert.ok(parts[0].some(x => x.type === 'Image' || x.type === 'ImageURL'));
      assert.ok(parts[0].some(x => x.type === 'BT.group'));
    }
  );
});

test('Milky 附件通过文件动作发送，保留图文顺序和目标账号', async () => {
  const calls = [];
  await runtimeScope.run(
    {
      resources: new Map(),
      now: Date.now,
      action: async req => {
        calls.push(req);
        return [{ code: ResultCode.Ok, data: true }];
      }
    },
    async () => {
      const api = useSocial({ Platform: 'milky', BotId: '42' })[0];
      for (const scope of ['user', 'group']) {
        const receipt = await api.sendBlocks({ scope, id: '19' }, [
          { type: 'text', text: '前' },
          { type: 'attachment', url: 'https://example.org/a.zip' },
          { type: 'text', text: '后' }
        ]);
        assert.equal(receipt.data.confirmed, 3);
        const file = calls.at(-2);
        assert.equal(file.action, scope === 'user' ? 'file.send.user' : 'file.send.channel');
        assert.equal(file.payload.BotId, '42');
        assert.equal(file.payload.params.name, 'a.zip');
      }
    }
  );
});

test('最近会话按真实目标区分 QQ 四种会话，频道私信不按好友推送', async () => {
  const { socialConversation, socialTarget, getPushFormats } = await import('../lib/index.js');
  const base = { Platform: 'qq-bot', BotId: '42', UserId: 'person' };
  const dm = { ...base, name: 'private.message.create', OpenId: 'DIRECT:conversation' };
  const channel = { ...base, name: 'message.create', OpenId: 'DIRECT:g', SpaceId: 'GUILD:c', ChannelId: 'c', GuildId: 'g' };
  assert.deepEqual(socialConversation(channel), { scope: 'channel', id: 'c', guildId: 'g' });
  assert.deepEqual(socialConversation({ ...base, name: 'message.create', SpaceId: 'GROUP:c', ChannelId: 'c' }), {
    scope: 'group',
    id: 'c'
  });
  assert.deepEqual(socialConversation({ ...dm, OpenId: 'C2C:person' }), { scope: 'user', id: 'person' });
  assert.deepEqual(socialConversation(dm), { scope: 'direct', id: 'conversation' });
  assert.equal(socialConversation({ ...dm, OpenId: '' }), undefined);
  assert.equal(socialConversation({ ...dm, Target: { scope: 'c2c', targetId: 'person' } }), undefined);
  assert.equal(socialConversation({ ...channel, Target: { scope: 'channel', targetId: 'x' } }), undefined);
  assert.equal(socialConversation({ ...channel, Target: { scope: 'channel', targetId: 'c', BotId: '43' } }), undefined);
  assert.throws(() => socialTarget('onebot', '42', { scope: 'direct', id: '123' }));
  const sends = [];
  await runtimeScope.run(
    {
      resources: new Map(),
      now: Date.now,
      action: async ({ action, payload }) => {
        if (action.startsWith('message.send')) sends.push([action, payload.target]);
        return [{ code: ResultCode.Ok, data: true }];
      }
    },
    async () => {
      const f = await getPushFormats('qq-bot', '42', 'direct');
      assert.ok(f.supported && !f.types.includes('mention'));
      await useSocial(base)[0].sendBlocks(socialConversation(dm), [{ type: 'text', text: 'hi' }]);
    }
  );
  assert.deepEqual(sends, [['message.send.target', { scope: 'direct', targetId: 'conversation', BotId: '42' }]]);
});
test('目标保留房间和订阅流话题，缺少频道 ID 不把服务器当成频道', async () => {
  const { socialConversation } = await import('../lib/index.js');
  const guild = { Platform: 'discord', BotId: '42', name: 'message.create', GuildId: 'guild' };
  assert.equal(socialConversation(guild), undefined);
  assert.deepEqual(socialConversation({ ...guild, Platform: 'heybox', ChannelId: '22' }), { scope: 'channel', id: '22', guildId: 'guild' });
  const stream = { ...guild, Platform: 'zulip', ChannelId: '12', value: { display_recipient: 'dev', subject: 'topic' } };
  assert.deepEqual(socialConversation(stream), { scope: 'group', id: 'dev', topic: 'topic' });
  assert.equal(socialConversation({ ...stream, value: {} }), undefined);
});

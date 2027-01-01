import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

test('无 Console 时由框架接收 QQ 事件，拦截主动消息并保存关系和回执', async t => {
  const cwd = process.cwd(),
    dir = mkdtempSync(join(tmpdir(), 'core-contacts-'));
  process.chdir(dir);
  process.env.CFG_PATH = join(dir, 'test.yaml');
  writeFileSync(process.env.CFG_PATH, 'apps: []\n');
  const { onProcessor, socialContacts: contacts, useSocial, useGuild, ResultCode, getConfig, shutdownLogger } = await import('../lib/index.js');
  const { runtimeScope } = await import('../lib/common/runtime-scope.js');
  t.after(async () => {
    contacts.close();
    getConfig().dispose();
    await shutdownLogger();
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  });
  const a = { platform: 'qq-bot', botId: '42' },
    ctx = { Platform: 'qq-bot', BotId: '42' },
    to = { scope: 'user', id: 'person' };
  const emit = async (tag, name = 'private.notice.create', extra = {}) => {
    onProcessor(name, { ...ctx, UserId: to.id, MessageId: tag, tag, ...extra });
    await wait(30);
  };
  let sent = 0;
  await runtimeScope.run(
    {
      resources: new Map(),
      now: Date.now,
      action: async ({ action }) => {
        if (action === 'guild.bot.info') return [{ code: ResultCode.Ok, data: { allowsProactiveMessages: false } }];
        sent++;
        return [{ code: ResultCode.Ok, data: true }];
      }
    },
    async () => {
      const api = useSocial(ctx)[0];
      await emit('C2C_MSG_REJECT');
      assert.equal(contacts.get(a, to)?.reach.proactive, 'no');
      assert.equal((await api.sendText(to, 'blocked')).code, ResultCode.Fail);
      assert.equal(sent, 0);
      await emit('C2C_MSG_RECEIVE');
      assert.equal((await api.sendText(to, 'test')).code, ResultCode.Ok);
      assert.equal(sent, 1);
      await emit('FRIEND_DEL', 'private.friend.remove');
      contacts.close();
      assert.equal(contacts.get(a, to).reach.lastPush.state, 'confirmed');
      assert.match(contacts.reason(a, to), /解除/);
      assert.equal(contacts.reason({ ...a, botId: '43' }, to), '');
      assert.equal(contacts.reason(a, { scope: 'direct', id: to.id }), '');
      await useGuild(ctx)[0].botInfo({ guildId: to.id });
      assert.match(contacts.reason(a, { scope: 'group', id: to.id }), /禁止/);
      assert.equal(sent, 1);
      const account = { platform: 'icqq', botId: '42' };
      const user = { scope: 'user', id: '123' };
      const group = { scope: 'group', id: '123' };
      const icqq = { Platform: 'icqq', BotId: '42' };
      await useSocial(icqq)[0].deleteFriend(user.id);
      assert.match(contacts.reason(account, user), /解除/);
      assert.equal(contacts.reason(account, group), '');
      await useGuild(icqq)[0].leave({ guildId: group.id });
      assert.match(contacts.reason(account, group), /解除/);
      contacts.recordSnapshot(account, 'friends', [{ id: '123', name: '好友', note: '' }], Date.now(), { complete: true });
      assert.equal(contacts.reason(account, user), '');
    }
  );
});

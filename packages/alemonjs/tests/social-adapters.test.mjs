import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { useSocial, ResultCode, socialPlatforms, socialCapabilities, getConfig, shutdownLogger } from '../lib/index.js';

test.after(async () => {
  getConfig().dispose();
  await shutdownLogger();
});

// Static coverage of registration sites. Delivery and account permissions require adapter fixtures.
test('通讯录与主动发送的公开能力和适配器注册范围一致', () => {
  const issues = [];
  for (const name of [...socialPlatforms, 'douyinbot']) {
    const read = file => {
      const url = new URL('../../' + name + '/src/' + file + '.ts', import.meta.url);
      return existsSync(url) ? readFileSync(url, 'utf8') : '';
    };
    const driver = read('driver');
    const code = [read('index'), read('register'), driver, read('adapter')].join('\n');
    const c = socialCapabilities(name);
    const has = action => code.includes("'" + action + "'") || code.includes('"' + action + '"');
    const factory = /\bsendActions\s*\(/.test(driver);
    for (const scope of ['user', 'channel']) {
      const allowed = scope === 'user' ? c.sendUser : c.sendGroup;
      const registered = factory
        ? !new RegExp('\\b' + scope + '\\s*:\\s*false\\b').test(driver)
        : has(name === 'qq-bot' ? 'message.send.target' : 'message.send.' + scope);
      if (allowed !== registered) issues.push({ name, scope, allowed, registered });
    }
    for (const [feature, action] of [
      ['friends', c.paged ? 'social.directory' : 'me.friends'],
      ['groups', c.paged ? 'social.directory' : 'guild.list'],
      ['members', 'member.list']
    ]) {
      if (c[feature] && !has(action)) issues.push({ name, feature, action });
    }
  }
  assert.deepEqual(issues, []);
});

test('每个目标类型的 Hook 路由与推送能力一致，拒绝路径不触发发送', async () => {
  const { runtimeScope } = await import('../lib/common/runtime-scope.js');
  const calls = [];
  const action = async request => {
    calls.push(request);
    return [{ code: ResultCode.Ok, data: { usages: {}, combinations: {} } }];
  };
  await runtimeScope.run({ resources: new Map(), now: Date.now, action }, async () => {
    for (const Platform of [...socialPlatforms, 'douyinbot']) {
      const BotId = Platform === 'onebot' ? 'qq:42' : '42';
      const [api] = useSocial({ Platform, BotId });
      for (const scope of ['user', 'group', 'channel', 'direct']) {
        const label = Platform + '/' + scope;
        const id = scope !== 'group' ? '91' : Platform === 'telegram' ? '-91' : Platform === 'irc' ? '#fixture' : '91';
        const to = { scope, id, ...(scope === 'channel' ? { guildId: '75' } : {}) };
        const formats = await api.pushFormats(scope);
        calls.length = 0;
        if (!formats.supported) {
          await assert.rejects(api.sendText(to, 'fixture'), label);
          assert.equal(calls.length, 0, label);
          continue;
        }
        assert.equal((await api.sendText(to, 'fixture')).code, ResultCode.Ok, label);
        assert.equal(calls.length, 1, label);
        const { payload, action } = calls[0];
        assert.equal(action, Platform === 'qq-bot' ? 'message.send.target' : scope === 'user' ? 'message.send.user' : 'message.send.channel', label);
        assert.deepEqual(payload.event, { Platform, BotId }, label);
        assert.equal(payload.BotId, BotId, label);
        assert.deepEqual(payload.target, { BotId, targetId: id, scope: scope === 'user' ? 'c2c' : scope }, label);
      }
    }
  });
});

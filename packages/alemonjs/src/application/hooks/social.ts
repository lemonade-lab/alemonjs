import { hasControlCharacter } from '../../common/control-character.js';
import { socialContacts } from './social-contacts';
import { getPushFormats, checkPushFormats } from './push-formats';
export { getPushFormats, checkPushFormats, type PushFormats } from './push-formats';
import { Format, type DataEnums, ResultCode, createResult, sendAction } from './common';
import { createActionCaller, resolveActionContext } from './action-context';
import { guildCapabilities } from './guild-management';
import { useMember } from './member';
import { contactRows } from './guild-directory';
import type { ActionContext } from '../../types';

const basic = ['onebot', 'milky', 'icqq', 'douyin', 'wechat'];
const servers = ['discord', 'kook', 'qq-bot'];
const followers = ['wechat-official', 'line'];
const paged = [
  'qq-bot',
  'discord',
  'kook',
  'line',
  'twitch',
  'irc',
  'slack',
  'mattermost',
  'zulip',
  'matrix',
  'google-chat',
  'feishu',
  'heybox',
  'wechat-official'
];
const workspace = ['slack', 'mattermost', 'zulip'];
const privateOnly = ['instagram', 'messenger', 'wechat-official', 'wechat-kf', 'whatsapp', 'wechat-clawbot'];
const both = [
  ...basic,
  ...servers,
  ...workspace,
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
  'bubble'
];

export const socialPlatforms = Object.freeze([...both, ...privateOnly, 'matrix']);
export type SocialDestination = { scope: 'user' | 'group' | 'channel' | 'direct'; id: string; guildId?: string; topic?: string };

export function socialCapabilities(platform: string) {
  const v12 = guildCapabilities(platform).v12;
  const friends = basic.includes(platform) || workspace.includes(platform) || followers.includes(platform);
  const groups = basic.includes(platform) || servers.includes(platform) || (paged.includes(platform) && !followers.includes(platform));
  const members = groups && !['zulip', 'irc'].includes(platform);
  const channels = servers.includes(platform);
  const sendUser = both.includes(platform) || privateOnly.includes(platform);
  const sendGroup = both.includes(platform) || platform === 'matrix';
  const features: string[] = [];

  for (const [key, on] of Object.entries({ friends, groups, members, sendUser, sendGroup, channels })) { if (on) { features.push(key); } }
  if (['onebot', 'milky', 'icqq'].includes(platform) && !v12) { features.push('rename', 'leave', 'kick', 'mute', 'card', 'admin', 'requests', 'decide'); }
  if (['icqq', 'milky'].includes(platform)) { features.push('deleteFriend'); }
  if (['slack', 'matrix', 'mattermost', 'feishu'].includes(platform)) { features.push('rename', 'kick'); }
  if (['matrix', 'slack', 'irc'].includes(platform)) { features.push('leave'); }
  if (platform === 'heybox') { features.push('kick'); }
  if (['discord', 'kook'].includes(platform)) { features.push('card'); }
  if (platform === 'douyin') { features.push('rename'); }
  if (platform === 'discord') { features.push('kick', 'mute', 'rename', 'leave'); }
  if (platform === 'kook') { features.push('kick', 'leave'); }
  if (platform === 'qq-bot') { features.push('kick', 'mute'); }

  return {
    features,
    friends,
    groups,
    members,
    sendUser,
    sendGroup,
    channels,
    friendKind: workspace.includes(platform) ? 'directory' : followers.includes(platform) ? 'followers' : 'friends',
    groupKind: channels ? 'guild' : platform === 'heybox' ? 'room' : platform === 'zulip' ? 'stream' : 'group',
    paged: paged.includes(platform),
    partial: paged.includes(platform) || servers.includes(platform) || ['douyin', 'wechat'].includes(platform)
  };
}

function valid(id: unknown): id is string {
  return typeof id === 'string' && !!id && id.trim() === id && id.length <= 256 && !hasControlCharacter(id);
}
export function socialTarget(platform: string, botId: string, to: SocialDestination) {
  const c = socialCapabilities(platform);

  if (!valid(botId) || !valid(to?.id) || !['user', 'group', 'channel', 'direct'].includes(to.scope)) { throw Error('无效的账号或推送目标'); }
  if (to.scope === 'direct' && platform !== 'qq-bot') { throw Error('不支持频道私信目标'); }
  const user = to.scope === 'user' || to.scope === 'direct';

  if (user ? !c.sendUser : !c.sendGroup) { throw Error('平台不支持此推送类型'); }
  if (!user && ['discord', 'kook', 'heybox'].includes(platform) && to.scope !== 'channel') { throw Error('必须指定文字频道'); }
  if (to.scope === 'channel' && !c.channels && platform !== 'heybox') { throw Error('不支持频道目标'); }
  if (to.scope === 'channel' && platform === 'heybox' && !valid(to.guildId)) { throw Error('必须指定房间 ID'); }
  if (to.guildId !== undefined && (to.scope !== 'channel' || !valid(to.guildId))) { throw Error('无效的频道归属'); }
  if (to.topic !== undefined && (platform !== 'zulip' || user || !valid(to.topic))) { throw Error('无效的话题'); }
  if (platform === 'telegram' && !(user ? /^[1-9]\d*$/ : /^-[1-9]\d*$/).test(to.id)) { throw Error('请核对 Telegram 用户或群 ID'); }
  if (platform === 'irc' && (/[,\s]/.test(to.id) || user === /^[#&!+]/.test(to.id))) { throw Error('请提供单个有效的 IRC 目标'); }
  if (user && ['heybox', 'zulip'].includes(platform) && (!/^[1-9]\d*$/.test(to.id) || !Number.isSafeInteger(Number(to.id)))) { throw Error('无效的用户 ID'); }

  return { scope: to.scope === 'user' ? ('c2c' as const) : to.scope, targetId: to.id, BotId: botId };
}

// Resolve a reusable destination only when the incoming conversation identifies it unambiguously.
export function socialConversation(e: Record<string, any>): SocialDestination | undefined {
  const platform = e.Platform;
  const privateChat = e.name === 'private.message.create';

  if ((!privateChat && e.name !== 'message.create') || !valid(platform) || !valid(e.BotId)) { return; }
  const target = e.Target;

  if (target && ((target.BotId && target.BotId !== e.BotId) || !valid(target.targetId))) { return; }
  const space = String(e.SpaceId ?? '');
  const open = String(e.OpenId ?? '');
  const guildId = e.GuildId;
  let to: SocialDestination;

  if (privateChat) {
    if (target && !['c2c', 'direct'].includes(target.scope)) { return; }
    if (platform === 'qq-bot' && (open.startsWith('DIRECT:') || target?.scope === 'direct')) {
      const id = open.startsWith('DIRECT:') ? open.slice(7) : target.targetId;

      if (target && (target.scope !== 'direct' || target.targetId !== id)) { return; }
      to = { scope: 'direct', id };
    } else {
      if (target?.scope === 'direct') { return; }
      if (platform === 'zulip' && Array.isArray(e.value?.display_recipient) && e.value.display_recipient.length > 2) { return; }
      const id = platform === 'irc' ? open || e.UserId : e.UserId;

      if (platform === 'qq-bot' && ((open !== 'C2C:' + id && (!target || open)) || (target && target.targetId !== id))) { return; }
      to = { scope: 'user', id };
    }
  } else {
    if (target && !['channel', 'group'].includes(target.scope)) { return; }
    const id = e.ChannelId || target?.targetId;

    if (platform === 'qq-bot') {
      const scope = space.startsWith('GROUP:') ? 'group' : space.startsWith('GUILD:') ? 'channel' : target?.scope;

      if (!scope || (target && target.scope !== scope)) { return; }
      const address = id || (scope === 'group' ? guildId : undefined);

      if (space && space !== (scope === 'group' ? 'GROUP:' : 'GUILD:') + address) { return; }
      if (target && target.targetId !== address) { return; }
      to = { scope, id: address, ...(scope === 'channel' && guildId ? { guildId } : {}) };
    } else if (['discord', 'kook', 'heybox'].includes(platform)) {
      if (!id || (target && target.targetId !== id)) { return; }
      to = { scope: 'channel', id, ...(guildId ? { guildId } : {}) };
    } else if (platform === 'zulip') {
      const stream = e.value?.display_recipient;
      const topic = e.value?.subject;

      if (!valid(stream) || !valid(topic)) { return; }
      to = { scope: 'group', id: stream, topic };
    } else {
      to = { scope: 'group', id: id || guildId };
    }
  }
  try {
    socialTarget(platform, e.BotId, to);

    return to;
  } catch {

  }
}

// A truncated or overlapping snapshot must never authorize deletion of absent contacts.
function incomplete(raw: unknown, kind: 'friends' | 'groups' | 'members', rows: { id: string }[]) {
  const count = new Set(rows.map(row => row.id)).size;

  if (count !== rows.length) { return true; }
  let page: any = raw;

  for (let i = 0; i < 5 && page && !Array.isArray(page); i++) {
    if (
      page.partial
      || page.Partial
      || page.HasMore
      || page.has_more
      || page.hasMore
      || page.NextCursor
      || page.next_cursor
      || page.next
      || Number(page.Total ?? page.total) > count
    ) { return true; }
    page = page.Items ?? page.items ?? page[kind] ?? page.openid ?? page.data;
  }

  return false;
}

export function useSocial(input?: ActionContext) {
  const ctx = resolveActionContext(input);
  const Platform = ctx.Platform ?? '',
    BotId = ctx.BotId ?? '';
  const caps = socialCapabilities(Platform);
  const event = { Platform, BotId };
  const call = createActionCaller(event);

  async function fetchDirectory(kind: 'friends' | 'groups', check: () => void = () => {}) {
    if (!valid(BotId) || !caps[kind]) { throw Error('不支持该通讯录'); }
    if (!caps.paged) {
      check();
      const r = (await sendAction({ action: kind === 'friends' ? 'me.friends' : 'guild.list', payload: { event, BotId } })).find(x => x.code === ResultCode.Ok);

      if (!r) { throw Error('列表查询失败'); }
      const rows = contactRows(r.data, kind);

      return { rows, partial: caps.partial || incomplete(r.data, kind, rows) };
    }
    const rows: { id: string; name: string; note: string }[] = [];
    let after: string | undefined;
    const seen = new Set<string>();

    for (let page = 0; page < 1000; page++) {
      check();
      const r = await call('social.directory', { kind, after });

      if (r.code !== ResultCode.Ok || !Array.isArray(r.data?.items)) { throw Error('通讯录查询失败'); }
      for (const x of r.data.items) {
        if (typeof x.id === 'number' && !Number.isSafeInteger(x.id)) { throw Error('标识精度不足'); }
        const id = String(x.id ?? '');

        if (!valid(id)) { throw Error('通讯录标识无效'); }
        rows.push({ id, name: String(x.name || id), note: String(x.note ?? '') });
      }
      after = r.data.next;
      if (!after) { return { rows, partial: true }; }
      if (typeof after !== 'string' || seen.has(after)) { throw Error('通讯录游标重复或无效'); }
      seen.add(after);
    }
    throw Error('通讯录超过分页上限');
  }
  const account = { platform: Platform, botId: BotId };

  async function directory(kind: 'friends' | 'groups', check: () => void = () => {}) {
    const started = Date.now();
    const data = await fetchDirectory(kind, check);

    check();
    socialContacts.recordSnapshot(account, kind, data.rows, started, { complete: !data.partial });

    return data;
  }
  async function members(guildId: string, options: { ordinaryGroup?: boolean; check?: () => void } = {}) {
    if (!valid(BotId) || !valid(guildId) || !caps.members) { throw Error('不支持成员列表'); }
    const hook = useMember({
      ...event,
      GuildId: guildId,
      ...(Platform === 'qq-bot' ? { SpaceId: (options.ordinaryGroup ? 'GROUP:' : 'GUILD:') + guildId } : {})
    })[0];
    const limit = Platform === 'kook' || Platform === 'heybox' ? 50 : 100;
    let reportedTotal = 0;
    let partial = false;
    let after: string | undefined = Platform === 'qq-bot' ? '0' : undefined;
    const seen = new Set<string>();
    const rows: ReturnType<typeof contactRows> = [];

    for (let i = 0; i < 1000; i++) {
      options.check?.();
      const r = await hook.list({ guildId, ...(caps.paged || Platform === 'qq-bot' ? { pagination: { After: after, Limit: limit } } : {}) });

      if (r.code !== ResultCode.Ok) { throw Error('成员查询失败'); }
      const batch = contactRows(r.data, 'members', guildId);

      rows.push(...batch);
      const meta = r.data as any;

      reportedTotal = Math.max(reportedTotal, Number(meta?.Total ?? meta?.total) || 0);
      partial ||= !!(meta?.partial || meta?.Partial);
      let next = meta?.NextCursor;

      if (Platform === 'qq-bot') {
        if (meta?.HasMore === false) { next = undefined; } else if (!next && meta?.HasMore) { throw Error('成员列表缺少下一页游标'); } else if (!next && batch.length === limit) { next = batch.at(-1)?.id; }
      } else if (!next && Platform === 'discord' && batch.length === limit) { next = batch.at(-1)?.id; } else if (!next && Platform === 'mattermost' && batch.length === limit) { next = String(i + 1); } else if (!next && Platform === 'heybox' && batch.length === limit) { next = String(rows.length); } else if (!next && Platform === 'kook' && meta?.meta?.page_total > i + 1) { next = String(i + 2); }
      if (!next) {
        partial ||= (caps.partial && Platform !== 'qq-bot') || reportedTotal > rows.length || incomplete(meta, 'members', rows);

        return { rows, partial };
      }
      if (typeof next !== 'string' || seen.has(next)) { throw Error('成员列表游标重复或无效'); }
      seen.add(next);
      after = next;
    }
    throw Error('成员列表超过分页上限');
  }
  async function prepare(to: SocialDestination, blocks: import('../../types/console-design').ReplyBlock[]) {
    const target = socialTarget(Platform, BotId, to);
    const { prepareMessages } = await import('./social-content.js');

    checkPushFormats(await getPushFormats(Platform, BotId, to.scope), blocks);
    const parts = await prepareMessages(Platform, target, blocks);

    if (Platform !== 'milky') { return parts; }

    // Milky only renders a placeholder for files inside a message segment.
    // Expose each file as its own delivery so a retry can resume after it.
    return parts.flatMap(part => {
      const groups: DataEnums[][] = [];

      for (const item of part) {
        if (item.type === 'Attachment' || !groups.length || groups.at(-1)?.[0].type === 'Attachment') { groups.push([item]); } else { groups.at(-1).push(item); }
      }

      return groups;
    });
  }
  async function send(to: SocialDestination, format: DataEnums[], options?: { replyId?: string }) {
    const denial = socialContacts.reason(account, to);

    if (denial) { return createResult(ResultCode.Fail, denial, null); }
    const result = await transmit(to, format, options?.replyId);
    const confirmed = result.code === ResultCode.Ok;

    try {
      socialContacts.recordDelivery(account, to, {
        at: Date.now(),
        state: confirmed ? 'confirmed' : 'unconfirmed',
        detail: confirmed ? '' : '平台未确认'
      });
    } catch {
      console.warn('[alemonjs] 联系人推送结果写入失败');
    }

    return result;
  }
  async function transmit(to: SocialDestination, format: DataEnums[], replyId?: string) {
    const target = socialTarget(Platform, BotId, to);

    if (!Array.isArray(format) || !format.length) { throw Error('消息不能为空'); }
    const user = to.scope === 'user';

    if (Platform === 'milky' && format.some(x => x.type === 'Attachment')) {
      const item = format[0];

      if (format.length !== 1 || item.type !== 'Attachment') { throw Error('Milky 附件请通过 prepare 分条发送'); }
      const url = new URL(item.value);

      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) { throw Error('附件需要公开 HTTP(S) 地址'); }
      const name = item.options?.filename || url.pathname.split('/').pop() || 'attachment';
      const params = { file: item.value, name };
      const results = await (user
        ? sendAction({ action: 'file.send.user', payload: { UserId: to.id, event, BotId, target, params } })
        : sendAction({ action: 'file.send.channel', payload: { ChannelId: to.id, event, BotId, target, params } })
      ).catch(() => []);
      const ok = results.length > 0 && results.every(x => x.code === ResultCode.Ok && x.data !== false);

      return createResult(ok ? ResultCode.Ok : ResultCode.Fail, ok ? '附件已提交' : '平台未确认附件', null);
    }
    const action = Platform === 'qq-bot' ? 'message.send.target' : user ? 'message.send.user' : 'message.send.channel';
    const payload = {
      event,
      BotId,
      target,
      ...(user ? { UserId: to.id } : { ChannelId: to.id, GuildId: to.guildId ?? (to.scope === 'group' ? to.id : undefined) }),
      params: { format, ...(replyId ? { replyId } : {}), ...(to.topic ? { topic: to.topic } : {}) }
    };
    const results = await sendAction({ action, payload }).catch(() => []);
    const ok = results.length > 0 && results.every(x => x.code === ResultCode.Ok && x.data !== false);

    return createResult(ok ? ResultCode.Ok : ResultCode.Fail, ok ? '操作已提交' : '平台未确认全部消息', null);
  }

  return [
    {
      capabilities: () => socialCapabilities(Platform),
      pushFormats: (scope: SocialDestination['scope']) => getPushFormats(Platform, BotId, scope),
      directory,
      // Importers with their own transaction persist only after their commit.
      fetchDirectory,
      members,
      async deleteFriend(userId: string) {
        if (!caps.features.includes('deleteFriend') || !valid(BotId) || !/^\d+$/.test(userId) || Number(userId) <= 0 || !Number.isSafeInteger(Number(userId))) { throw Error('无效的好友操作'); }
        const started = Date.now();
        const r = await sendAction({ action: 'friend.delete', payload: { event, BotId, UserId: userId, params: {} } });
        const ok = r.length && r.every(x => x.code === ResultCode.Ok && x.data !== false);

        if (ok) { socialContacts.recordRemoval(account, { scope: 'user', id: userId }, started); }

        return createResult(ok ? ResultCode.Ok : ResultCode.Fail, 'friend.delete', null);
      },
      send,
      supportsReply: true,
      prepare,
      async sendBlocks(to: SocialDestination, blocks: import('../../types/console-design').ReplyBlock[]) {
        const parts = await prepare(to, blocks);
        let confirmed = 0;

        for (const format of parts) {
          const result = await send(to, format);

          if (result.code !== ResultCode.Ok) { break; }
          confirmed++;
        }

        return createResult(confirmed === parts.length ? ResultCode.Ok : ResultCode.Fail, 'social.sendBlocks', { confirmed, total: parts.length });
      },
      sendText(to: SocialDestination, text: string) {
        if (typeof text !== 'string' || !text.trim() || text.length > 4000) { throw Error('消息应为 1 至 4000 字'); }

        return send(to, Format.create().addText(text).value);
      }
    }
  ] as const;
}

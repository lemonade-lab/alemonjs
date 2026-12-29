import { queryMediaQuota } from '../../hooks/media.js';
import { createActionCaller } from '../../hooks/action-context.js';
import { estimateMaterials } from '../../media-plan.js';
import { invalidMention } from './bubbles.js';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sendAction } from '../cbp/processor/actions.js';
import { Format } from '../../format/message-format.js';
import { ResultCode } from '../../../common/variable.js';
import { runtimeScope } from '../../../common/runtime-scope.js';
import { composeBubbles, directFormat } from './blocks.js';
import { check, home, validateBlocks } from './storage.js';
import type { EventsEnum } from '../../../types/index.js';

const qq = ['friends', 'groups', 'members', 'sendUser', 'sendGroup', 'rename', 'leave', 'kick', 'mute', 'card', 'admin', 'requests', 'decide'];
const features: Record<string, string[]> = {
  onebot: qq,
  icqq: qq,
  milky: [...qq, 'deleteFriend'],
  douyin: ['friends', 'groups', 'members', 'rename', 'sendUser', 'sendGroup'],
  'qq-bot': ['groups', 'members', 'kick', 'mute'],
  discord: ['groups', 'members', 'kick', 'mute', 'rename', 'leave'],
  kook: ['groups', 'members', 'kick', 'mute', 'leave'],
  'wechat-official': ['friends']
};

type Bot = { Platform: string; BotId: string; seen: number; state: string; reconnects?: number; features: string[] };
const bots = new Map<string, Bot>();
const requests = new Map<string, { bot: string; kind: string; flag: string; user: string; group: string; subType: string; time: number; filtered: boolean }>();

function remember(Platform: string, BotId: string, state?: string, reconnects?: number) {
  if (!Platform || !BotId) {
    return;
  }
  const key = JSON.stringify([Platform, BotId]);
  const last = bots.get(key);

  if (last && !state) {
    last.seen = Date.now();
    if (last.state === 'offline' || last.state === 'stopped') {
      last.state = 'observed';
    }

    return key;
  }
  if (!last && bots.size >= 128) {
    bots.delete(bots.keys().next().value);
  }
  bots.set(key, {
    Platform,
    BotId,
    seen: Date.now(),
    state: state || last?.state || 'observed',
    reconnects: reconnects ?? last?.reconnects,
    features: Object.hasOwn(features, Platform) ? features[Platform] : []
  });

  return key;
}
export function observe(event: EventsEnum) {
  if (runtimeScope.getStore() || !event.BotId || !event.Platform) {
    return;
  }
  const bot = remember(String(event.Platform), String(event.BotId), event.name === 'connection.ready' ? 'ready' : undefined);

  if (!bot || !['private.friend.add', 'private.guild.add'].includes(event.name) || !bots.get(bot)?.features.includes('requests')) {
    return;
  }
  const raw = event['value'];
  const tag = String(event['tag'] || '');

  if (event.Platform === 'onebot' && !raw?.flag && !tag.startsWith('REQUEST_')) {
    return;
  }
  if (tag === 'milky.group_invitation') {
    return;
  }
  const flag = String(raw?.flag || event['MessageId'] || '');

  if (!flag || [...requests.values()].some(x => x.bot === bot && x.kind === event.name && x.flag === flag)) {
    return;
  }
  if (requests.size >= 200) {
    requests.delete(requests.keys().next().value);
  }
  requests.set(randomUUID(), {
    bot,
    kind: event.name,
    flag,
    user: String(event['UserId'] ?? ''),
    group: String(raw?.data?.group_id ?? raw?.group_id ?? event['GuildId'] ?? ''),
    subType: raw?.sub_type === 'invite' || tag.includes('invited') ? 'invite' : 'add',
    time: Date.now(),
    filtered: !!raw?.data?.is_filtered
  });
}
function rows(result: any, groups: boolean) {
  const list = Array.isArray(result)
    ? result
    : result?.Items ?? result?.items ?? result?.data ?? result?.friends ?? result?.groups ?? result?.members ?? result?.openid;

  if (!Array.isArray(list)) {
    if (list && list !== result) {
      return rows(list, groups);
    }

    return [];
  }

  return list
    .map(x => {
      const u = x?.user || x?.User || x;
      const id = String(
        groups ? x.GuildId ?? x.group_id ?? x.guild_id ?? x.id ?? '' : u.UserId ?? u.user_id ?? u.id ?? u.uid ?? (typeof u === 'string' ? u : '')
      );
      const name = groups
        ? x.GuildName ?? x.group_name ?? x.guild_name ?? x.name
        : x.card ?? x.nick ?? x.MemberName ?? u.UserName ?? u.nickname ?? u.username ?? u.name ?? u.user_name;

      return { id, name: String(name || u.nickname || id), note: String(groups ? x.MemberCount ?? x.member_count ?? '' : x.role ?? x.Role ?? u.remark ?? '') };
    })
    .filter(x => x.id);
}
const reading = ['groups', 'members', 'friends'];

async function discoverAccounts() {
  const statuses = await sendAction({ action: 'connection.status', payload: {} }).catch(() => []);

  for (const r of statuses) {
    if (r.code !== ResultCode.Ok) {
      continue;
    }
    if (Array.isArray(r.data?.bots)) {
      for (const b of r.data.bots) {
        remember(r.data.Platform, b.BotId, b.state, b.reconnectAttempts);
      }
    } else if (r.data?.selfId && r.data?.apiBaseUrl) {
      remember('milky', String(r.data.selfId), r.data.state);
    }
  }
}

export async function social(input: Record<string, any>) {
  const { op, bot, group = '', user = '', value } = input;

  if (op === 'bots') {
    if (!bots.size || input.refresh) {
      await discoverAccounts();
    }

    return [...bots].map(([key, b]) => ({ ...b, key }));
  }
  if (op === 'mediaInfo') {
    const { platform, uploads } = input;
    check(typeof platform === 'string' && Number.isSafeInteger(uploads) && uploads >= 0 && uploads <= 48, '无效的图片预判参数');
    if (input.refresh === true || ![...bots.values()].some(b => b.Platform === platform)) await discoverAccounts();
    const accounts = [...bots]
      .filter(([, b]) => b.Platform === platform && !['offline', 'stopped'].includes(b.state))
      .map(([key, b]) => ({ key, id: b.BotId }));
    const selected = bot ? accounts.find(b => b.key === bot) : accounts.length === 1 ? accounts[0] : undefined;
    if (!selected) return { accounts };
    const call = createActionCaller({ Platform: platform, BotId: selected.id });
    const caps = await call('media.resource.capabilities', {});
    const spec = caps.code === ResultCode.Ok && caps.data?.usages?.markdown;
    if (!spec) return { accounts, bot: selected.key };
    const estimated = estimateMaterials(uploads, spec);
    const quota = uploads && spec.list && spec.available !== false ? await queryMediaQuota(call, caps.data, 'markdown') : undefined;
    return { accounts, bot: selected.key, available: spec.available, estimated, quota: quota?.code === ResultCode.Ok ? quota.data : undefined };
  }
  const account = bots.get(bot);

  check(account?.features.includes(op), '当前账号不支持此操作');
  if (op === 'requests') {
    const list = [];

    for (const [id, r] of requests) {
      if (Date.now() - r.time > 86400000) {
        requests.delete(id);
        continue;
      }
      if (r.bot === bot) {
        list.push({
          id,
          name: r.kind === 'private.friend.add' ? '好友申请' : r.subType === 'invite' ? '群邀请' : '入群申请',
          note: [r.user, r.group, new Date(r.time).toLocaleString()].filter(Boolean).join(' · ')
        });
      }
    }

    return list.reverse();
  }
  const { Platform, BotId } = account;
  const event = { Platform, BotId };

  check(typeof group === 'string' && typeof user === 'string' && group.length <= 256 && user.length <= 256, '无效操作对象');
  const target = (v: unknown) => typeof v === 'string' && v.trim() && v.length <= 256;

  if (!['friends', 'groups', 'sendUser', 'deleteFriend', 'decide'].includes(op)) {
    check(target(group), '缺少群 ID');
  }
  if (['sendUser', 'deleteFriend', 'mute', 'kick', 'admin', 'card'].includes(op)) {
    check(target(user), '缺少用户 ID');
  }
  const read = reading.includes(op);

  if (!read) {
    check(input.confirm === true, '请确认操作');
    check(account.state !== 'offline' && account.state !== 'stopped', '机器人已离线');
    check(
      !['onebot', 'milky'].includes(Platform) || [...bots.values()].filter(b => b.Platform === Platform).length === 1,
      '该适配器存在多个账号，无法确认操作目标'
    );
  }
  const queue: Record<string, unknown>[] = [];
  let action: string,
    params: Record<string, unknown> = {};
  const pending = requests.get(input.id);

  switch (op) {
    case 'friends':
      action = 'me.friends';
      break;
    case 'groups':
      action = 'guild.list';
      break;
    case 'members':
      action = 'member.list';
      if (input.after) {
        check(target(input.after), '无效游标');
        params = { After: input.after, Limit: 100 };
      }
      break;
    case 'sendUser':
    case 'sendGroup':
      action = op === 'sendUser' ? 'message.send.user' : 'message.send.channel';
      if (input.blocks !== undefined) {
        const blocks = validateBlocks(input.blocks);
        check(!blocks.some(b => invalidMention(b, op === 'sendUser')), '主动群消息只能提及指定用户，私信不支持提及');
        const values = { 'bot.id': BotId, platform: Platform, 'target.id': op === 'sendUser' ? user : group };
        const messages = await composeBubbles(blocks, values, { platform: Platform, direct: true });
        check(messages.length, '消息内容为空');
        const destination = { scope: op === 'sendUser' ? ('c2c' as const) : ('group' as const), targetId: op === 'sendUser' ? user : group, BotId };
        for (const { format } of messages) queue.push({ format: await directFormat(format, Platform, destination) });
      } else {
        check(typeof value === 'string' && value.trim() && value.length <= 4000, '消息应为 1 至 4000 字');
        params = { format: Format.create().addText(value).value };
      }
      break;
    case 'deleteFriend':
      action = 'friend.delete';
      break;
    case 'rename':
    case 'card':
      check(target(value), '请填写名称');
      action = op === 'rename' ? 'guild.update' : 'member.card';
      params = op === 'rename' ? { name: value } : { card: value };
      break;
    case 'leave':
      action = 'guild.leave';
      params = { isDismiss: false };
      break;
    case 'kick':
      action = 'member.kick';
      break;
    case 'mute':
      check(Number.isInteger(value) && value >= 0 && value <= 2592000, '禁言时长无效');
      action = 'member.mute';
      params = { duration: value };
      break;
    case 'admin':
      check(typeof value === 'boolean', '无效管理权限');
      action = 'member.admin';
      params = { enable: value };
      break;
    case 'decide':
      check(pending?.bot === bot && Date.now() - pending.time < 86400000 && typeof value === 'boolean', '申请已失效');
      action = pending.kind === 'private.friend.add' ? 'request.friend' : 'request.guild';
      params = { flag: pending.flag, subType: pending.subType, approve: value, group_id: pending.group, is_filtered: pending.filtered };
      break;
    default:
      throw Error('unknown action');
  }
  const audit = (status: string) => {
    if (read) {
      return;
    }
    mkdirSync(home(), { recursive: true, mode: 0o700 });
    appendFileSync(join(home(), 'audit.jsonl'), JSON.stringify({ time: Date.now(), action, Platform, BotId, group, user, status }) + '\n', { mode: 0o600 });
  };

  audit('start');
  if (op === 'decide') {
    requests.delete(input.id);
  }
  if (!queue.length) queue.push(params);
  for (const [index, payload] of queue.entries()) {
    const results = await sendAction({ action, payload: { event, BotId, GuildId: group, ChannelId: group, UserId: user, params: payload } }).catch(() => []);
    const ok = results.find(x => x.code === ResultCode.Ok);
    if (!ok) {
      audit('failed');
      if (op === 'decide') requests.set(input.id, pending);
      check(
        false,
        queue.length > 1
          ? '第 ' + (index + 1) + ' 个气泡未确认，已停止发送，已确认 ' + index + ' 个。'
          : '平台未确认成功，请检查机器人权限、连接和适配器支持情况',
        502
      );
    }
    if (read) return rows(ok.data, op === 'groups');
  }
  audit('ok');
  return [];
}

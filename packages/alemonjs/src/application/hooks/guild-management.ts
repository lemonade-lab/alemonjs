import { getConfigValue } from '../../common/config.js';
import type { GuildMuteState } from '../../types';

/** Static adapter contracts. These describe available routes, not live permissions. */
export function guildCapabilities(
  platform: string,
  config: Record<string, { version?: number }> = platform === 'onebot' ? getConfigValue() : undefined
) {
  const v12 = platform === 'onebot' && (config?.['@alemonjs/onebot']?.version ?? config?.onebot?.version) === 12;
  const groupAdmin = ['onebot', 'milky', 'icqq'].includes(platform) && !v12;
  const official = platform === 'qq-bot';
  const channels = platform === 'discord' || platform === 'kook';
  const douyin = platform === 'douyin';
  const telegram = platform === 'telegram';
  const scoped = telegram || ['line', 'slack', 'feishu', 'matrix', 'mattermost', 'google-chat', 'teams', 'twitch'].includes(platform);
  const directory = groupAdmin || official || v12 || channels || douyin;
  const events = directory || scoped;
  const moderation = groupAdmin || official;

  return {
    protocol: v12 ? 'OneBot 12' : platform === 'onebot' ? 'OneBot 11' : platform,
    v12,
    channels,
    scoped,
    directory,
    events,
    approval: moderation || douyin,
    approvalHistory: official,
    approvalReason: moderation,
    joinEvents: directory || ['telegram', 'slack', 'feishu', 'line'].includes(platform),
    recall: directory || ['telegram', 'slack', 'feishu', 'matrix', 'mattermost', 'google-chat', 'teams', 'twitch'].includes(platform),
    groupInfo: directory || ['telegram', 'line', 'slack', 'feishu', 'mattermost', 'google-chat', 'twitch'].includes(platform),
    memberInfo: directory || telegram || platform === 'line' || platform === 'teams',
    memberSearch: channels || douyin,
    members: telegram ? 'administrators' : scoped || channels || douyin ? 'partial' : directory ? 'directory' : 'none',
    rename: groupAdmin || douyin || ['discord', 'telegram', 'matrix', 'slack', 'feishu', 'mattermost'].includes(platform),
    kick: moderation || channels || ['telegram', 'matrix', 'slack', 'feishu', 'mattermost'].includes(platform),
    ban: official || channels || ['telegram', 'matrix', 'twitch'].includes(platform),
    blacklist: official,
    roles: channels,
    card: groupAdmin || channels,
    admin: groupAdmin || telegram,
    title: groupAdmin || telegram,
    mute: moderation || telegram || platform === 'discord',
    voiceMute: platform === 'kook',
    muteAll: moderation || telegram,
    muteState: official ? ('native' as const) : groupAdmin ? ('derived' as const) : ('none' as const),
    pins: platform === 'discord' || telegram || platform === 'slack',
    deleteMessage: ['discord', 'telegram', 'matrix', 'twitch', 'teams', 'slack'].includes(platform)
  };
}

// Only absolute deadlines. A missing field cannot establish that a member is unmuted.
function muteDeadline(raw: any): number | null {
  const value = raw.shut_up_timestamp ?? raw.shutup_time ?? raw.muted_until ?? raw.mute_end_time ?? raw.communication_disabled_until;

  if ((value === null || value === undefined)) { return raw.communication_disabled_until === null ? 0 : null; }
  if (typeof value !== 'number' && typeof value !== 'string') { return null; }
  const n = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) ? Date.parse(value) : /^\d+$/.test(String(value)) ? Number(value) : NaN;
  const ms = n < 1e12 ? n * 1000 : n;

  return Number.isSafeInteger(ms) && ms >= 0 && ms <= 8640000000000000 ? ms : null;
}

export function guildMemberProfile(platform: string, data: unknown, guildId: string, userId: string, requireIdentity = false) {
  const source = (data as any)?.data ?? data;
  const raw = source?.member ?? source;
  const identity = raw?.UserId ?? raw?.user_id ?? raw?.userId ?? raw?.user?.id ?? raw?.id;

  if (
    !raw
    || typeof raw !== 'object'
    || (identity !== null && identity !== undefined && typeof identity !== 'string' && !Number.isSafeInteger(identity))
    || (requireIdentity && (identity === null || identity === undefined))
    || String(raw.group_id ?? raw.guild_id ?? raw.GuildId ?? guildId) !== guildId
    || (identity !== null && identity !== undefined ? String(identity) !== userId : !['onebot', 'milky', 'icqq', 'qq-bot'].includes(platform))
  ) { throw Error('成员信息不匹配'); }
  const stamp = raw.JoinedAt ?? raw.joined_at ?? raw.join_time ?? raw.joinTime ?? raw.join_timestamp;
  const time = Number.isFinite(Number(stamp)) ? Number(stamp) : Date.parse(String(stamp));
  const role
    = platform === 'telegram'
      ? raw.status === 'creator'
        ? 'owner'
        : raw.status === 'administrator'
        ? 'admin'
        : raw.status
      : ['kook', 'discord', 'douyin'].includes(platform)
      ? 'unknown'
      : raw.role ?? raw.Role ?? raw.member_role ?? raw.permission_level;

  return {
    userId,
    guildId,
    name: String(
      raw.nick
        ?? raw.Nickname
        ?? raw.UserName
        ?? raw.nickname
        ?? raw.userName
        ?? raw.card
        ?? raw.user?.username
        ?? raw.user?.first_name
        ?? raw.displayName
        ?? raw.username
        ?? raw.user_displayname
        ?? raw.user_name
        ?? userId
    ),
    role: String(role ?? 'unknown').toLowerCase(),
    joinedAt: Number.isFinite(time) && time > 0 ? (time < 1e12 ? time * 1000 : time) : 0,
    mutedUntil: muteDeadline(raw),
    isBot: !!(raw.IsBot || raw.is_bot || raw.bot || raw.user?.bot),
    isMaster: raw.IsMaster === true
  };
}

/** A partial result never proves that nobody is muted. */
export function memberMuteState(value: unknown, guildId: string): GuildMuteState {
  const raw = value as any,
    data = raw?.data ?? raw;
  const rows = data?.members ?? data?.Items ?? data;

  if (!Array.isArray(rows) || !rows.length || [raw, data].some(x => x?.HasMore || x?.has_more || x?.NextCursor || Number(x?.Total ?? x?.total) > rows.length)) { throw Error('无法读取完整成员禁言信息'); }
  const members: GuildMuteState['members'] = [];

  for (const m of rows) {
    const stamp = m?.shut_up_timestamp ?? m?.shutup_time ?? m?.muted_until ?? m?.mute_end_time;
    const userId = String(m?.user_id ?? m?.UserId ?? '');

    if (
      !['number', 'string'].includes(typeof stamp)
      || !String(stamp).trim()
      || !Number.isFinite(Number(stamp))
      || Number(stamp) < 0
      || !userId.trim()
      || String(m.group_id ?? m.GuildId ?? guildId) !== guildId
    ) { throw Error('平台未完整提供成员禁言时间'); }
    const end = Number(stamp) * (Number(stamp) < 1e12 ? 1000 : 1);

    if (end > Date.now()) { members.push({ userId, userName: String(m.card || m.nickname || m.UserName || userId), expiresAt: new Date(end).toISOString() }); }
  }

  return { members };
}

/** Normalize application events, including adapters that deliver an invitation or a notice. */
export function guildRequestDetails(e: Record<string, any>) {
  const raw = e.value ?? {},
    data = raw.data ?? raw,
    tag = String(e.tag ?? e._tag ?? '');

  if (tag === 'milky.group_invitation' || raw.sub_type === 'invite') { return; }
  const userId = String(raw.member_openid ?? data.target_user_id ?? e.UserId ?? data.user_id ?? '');
  const questions = raw.verify_info?.review_qa_list ?? raw.verify_info?.questions;
  const stamp = raw.apply_at ?? raw.time;
  const time = Number(stamp) || Date.parse(stamp || '');

  return {
    userId,
    name: String(raw.username || e.UserName || userId),
    guildId: String(e.GuildId || raw.group_openid || data.group_id || raw.group_id || raw.groupId || e.groupId || e.ChannelId || ''),
    flag: String(raw.join_request_id ?? raw.flag ?? data.notification_seq ?? e.MessageId ?? ''),
    comment: String(raw.verify_info?.verify_message ?? data.comment ?? e.comment ?? data.request_comment ?? ''),
    questions: Array.isArray(questions) ? questions.map((x: any) => ({ question: String(x?.question ?? ''), answer: String(x?.answer ?? '') })) : [],
    createdAt: time > 0 ? (time < 1e12 ? time * 1000 : time) : 0,
    risk: String(raw.risk_tips || data.risk_tips || ''),
    source: String(raw.apply_source || ''),
    isBot: !!(raw.bot || data.is_bot),
    filtered: !!data.is_filtered,
    approved: !!raw.auto_approved,
    subtype: tag.includes('invited') ? 'invite' : 'add'
  };
}

/** Older Telegram adapters reported the operator. New adapters set the member directly. */
export function guildMemberSubjects(event: Record<string, any>) {
  if (event.Platform !== 'telegram' || event.MemberId || !['member.add', 'member.remove'].includes(event.name)) { return [event]; }
  const users = event.name === 'member.add' ? event.value?.new_chat_members : [event.value?.left_chat_member];

  if (!Array.isArray(users)) { return []; }

  return users
    .filter(m => m?.id && !m.is_bot)
    .map(m => ({
      ...event,
      MemberId: String(m.id),
      UserId: String(m.id),
      UserName: m.username || m.first_name || String(m.id),
      IsMaster: false,
      MessageId: String(event.MessageId || '') + ':' + m.id
    }));
}

/** Normalize the subject and source of a guild event without exposing adapter clients. */
export function guildEventDetails(e: Record<string, any>) {
  const raw = e.value ?? {};
  const request = e.name === 'private.guild.add' || !!(e.name === 'notice.create' && e.Platform === 'qq-bot' && raw.join_request_id);

  return {
    request,
    guildId: String(
      (e.Platform === 'teams' ? e.ChannelId : '')
        || e.GuildId
        || raw.group_openid
        || raw.data?.group_id
        || raw.group_id
        || raw.groupId
        || e.groupId
        || e.ChannelId
        || ''
    ),
    guildName: String(e.GuildName || raw.group_name || ''),
    userId: String(e.UserId || raw.member_openid || e.MemberId || ''),
    isBroadcast: e.Platform === 'telegram' && raw.chat?.type === 'channel',
    isBot: !!(e.IsBot || raw.author?.bot || raw.extra?.author?.bot || raw.user?.bot),
    role: String(e.Role || e.MemberRole || raw.author?.member_role || raw.member_role || raw.sender?.role || ''),
    eventId: e.MessageId || raw.event_id || raw.time,
    time: Number(e.Time ?? raw.time ?? raw.timestamp ?? 0)
  };
}

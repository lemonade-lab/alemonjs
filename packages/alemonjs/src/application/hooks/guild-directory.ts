import type { ActionContext } from '../../types';
import { ResultCode, createResult, type Result } from './common';
import { resolveActionContext } from './action-context';
import { useMember } from './member';
import { useChannel } from './channel';
import { useRole } from './role';
import { useGuild } from './guild';
import { guildCapabilities } from './guild-management';

function idOf(value: unknown) {
  if (typeof value !== 'string' && typeof value !== 'number') { throw Error('平台标识无效'); }
  const id = String(value);

  if (id.length === 0 || id !== id.trim() || id.length > 256 || id.includes('\0') || (typeof value === 'number' && !Number.isSafeInteger(value))) { throw Error('平台标识无效'); }

  return id;
}
function unpack(result: Result<unknown>, field: string) {
  const raw = result.data as any;
  const data = raw?.data ?? raw;
  const items = data?.Items ?? data?.items ?? data?.[field] ?? data?.memberIds ?? data;

  if (result.code !== ResultCode.Ok || !Array.isArray(items)) { throw Error('平台未返回列表'); }

  return {
    items: items,
    partial: !!(data?.has_more || data?.HasMore || data?.NextCursor || data?.meta?.page_total > 1 || Number(data?.meta?.total ?? data?.Total) > items.length)
  };
}
async function read<T>(query: () => Promise<T>): Promise<Result<T | null>> {
  try {
    return createResult(ResultCode.Ok, 'guild.directory', await query());
  } catch {
    return createResult(ResultCode.Fail, '无法读取或核对平台资料', null);
  }
}

/** A normalized read-only view. The low-level hooks retain the original platform results. */
export function useGuildDirectory(input?: ActionContext) {
  const event = resolveActionContext(input);
  const platform = event.Platform ?? '';
  const profile = guildCapabilities(platform);

  function guild() {
    return idOf(event.GuildId);
  }
  function check(x: any) {
    if (String(x?.guild_id ?? x?.group_id ?? x?.GuildId ?? guild()) !== guild()) { throw Error('归属不符'); }
  }

  return [
    {
      info: () => read(async () => {
          const groupId = guild();
          const channel = profile.scoped && platform !== 'telegram' && platform !== 'line';
          const result = channel ? await useChannel(event)[0].info({ channelId: groupId }) : await useGuild(event)[0].info({ guildId: groupId });
          const data = result.data as any;
          const r = data?.data?.group ?? data?.group ?? data?.data ?? data;
          const guildScope = profile.channels || (platform === 'qq-bot' && event.Target?.scope === 'channel');
          const reported = r?.ChannelId ?? r?.GuildId ?? r?.guild_id ?? r?.group_id ?? r?.id;

          if (result.code !== ResultCode.Ok || !r || idOf(reported ?? (guildScope ? undefined : groupId)) !== groupId) { throw Error('群资料不匹配'); }
          const owner = r.GuildOwnerId ?? r.owner_id ?? r.master_id ?? r.ownerId;

          return {
            groupId,
            name: String(r.ChannelName ?? r.title ?? r.GuildName ?? r.groupName ?? r.group_name ?? r.name ?? ''),
            description: String(r.Description ?? r.description ?? ''),
            memberCount: Number(r.MemberCount ?? r.memberCount ?? r.member_count ?? r.user_count ?? r.approximate_member_count ?? -1),
            ownerId: (owner === null || owner === undefined) || owner === '' ? '' : idOf(owner)
          };
        }),
      channels: () => read(async () => {
          const { items, partial } = unpack(await useChannel(event)[0].list({ guildId: guild() }), 'channels');

          return {
            partial,
            items: items.map(x => {
              check(x);
              const id = idOf(x.id ?? x.ChannelId);
              const text
                = platform === 'qq-bot'
                  ? String(x.type ?? x.ChannelType) === '0' || x.ChannelType === 'text'
                  : platform === 'discord'
                  ? ['0', '5'].includes(String(x.type))
                  : platform === 'kook'
                  ? String(x.type) === '1' && !x.is_category
                  : x.ChannelType === 'text';

              return { id, name: String(x.name ?? x.ChannelName ?? id), text };
            })
          };
        }),
      roles: () => read(async () => {
          const { items, partial } = unpack(await useRole(event)[0].list({ guildId: guild() }), 'roles');

          return {
            partial,
            items: items.map(x => {
              check(x);
              const id = idOf(x.id ?? x.role_id ?? x.RoleId);
              const locked
                = !!x.managed
                || id === guild()
                || id === '0'
                || x.name === '@everyone'
                || (platform === 'kook' && (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id))));

              return { id, name: String(x.name ?? x.RoleName ?? id), locked };
            })
          };
        }),
      members: (params: { keyword?: string; limit?: number; includeDetails?: boolean } = {}) => read(async () => {
          const guildId = guild(),
            limit = params.limit ?? 100;

          if (!Number.isInteger(limit) || limit < 1 || limit > 100) { throw Error('无效数量'); }
          const [members] = useMember(event);
          const { items, partial } = unpack(
            params.keyword ? await members.search({ guildId, keyword: params.keyword, limit }) : await members.list({ guildId, pagination: { Limit: limit } }),
            'members'
          );

          return {
            partial: partial || items.length >= limit || (!params.keyword && profile.members !== 'directory'),
            items: items.slice(0, limit).map(x => {
              check(x);
              const u = x.user ?? x.member ?? x;
              const id = idOf(typeof u === 'string' ? u : u.UserId ?? u.userId ?? u.user_id ?? u.member_id ?? u.id ?? u.name);

              return {
                id,
                ...(params.includeDetails === true ? memberDetails(x) : {}),
                name: String(x.nick || x.Nickname || u.UserName || u.displayName || u.display_name || u.username || u.first_name || u.nickname || u.name || id)
              };
            })
          };
        })
    }
  ] as const;
}

function memberDetails(item: any) {
  const stamp = item?.JoinedAt ?? item?.joined_at ?? item?.join_time ?? item?.joinTime ?? item?.join_timestamp;
  const value = Number.isFinite(Number(stamp)) ? Number(stamp) : Date.parse(String(stamp));

  return {
    joinedAt: Number.isFinite(value) && value > 0 ? (value < 1e12 ? value * 1000 : value) : 0,
    protected: !!(item?.IsBot || item?.IsMaster || item?.is_bot || item?.bot || item?.user?.bot)
  };
}
export function contactRows(raw: unknown, kind: 'friends' | 'groups' | 'members', guildId?: string) {
  function checkScope(item: any) {
    if (kind !== 'members' || !guildId) { return; }
    for (const scope of [item?.group_id, item?.guild_id, item?.GuildId]) {
      if (scope !== null && scope !== undefined && idOf(scope) !== guildId) { throw Error('成员列表群归属不符'); }
    }
  }
  let value: any = raw;

  for (let n = 0; n < 5 && !Array.isArray(value); n++) {
    checkScope(value);
    value = value?.Items ?? value?.items ?? value?.[kind] ?? value?.openid ?? value?.data;
  }
  if (!Array.isArray(value)) { throw Error('列表格式异常'); }

  return value.map((item: any) => {
    checkScope(item);
    const u = item?.user ?? item?.User ?? item;
    const group = kind === 'groups';
    const rawId = group
      ? item?.GuildId ?? item?.group_id ?? item?.guild_id ?? item?.id
      : u?.UserId ?? u?.user_id ?? u?.id ?? u?.uid ?? (typeof u === 'string' ? u : null);
    const id = idOf(rawId);
    const name = group
      ? item.GuildName ?? item.group_name ?? item.guild_name ?? item.name
      : item.user_displayname
        || item.card
        || item.card_name
        || item.nick
        || item.Nickname
        || item.MemberName
        || u.UserName
        || u.nickname
        || u.username
        || u.name
        || u.user_name;
    const role = String(item.role ?? item.Role ?? item.Roles?.join(',') ?? item.permission_level ?? '');
    const note = group ? item.MemberCount ?? item.member_count : kind === 'members' ? role : u.remark;

    return {
      id,
      name: String(name || id),
      note: String(note ?? ''),
      ...(kind === 'members' ? memberDetails(item) : {}),
      ...(kind === 'members' && role ? { role } : {})
    };
  });
}

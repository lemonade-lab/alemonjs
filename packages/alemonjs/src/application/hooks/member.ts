import { guildMemberProfile } from './guild-management';
import { translate } from '../../common/i18n.js';
import type { ActionContext, MessagingActionMap } from '../../types';
import { createActionCaller, resolveActionContext, resolveActionTarget } from './action-context';
import { MemberInfo, PaginationParams, PaginatedResult, Result, ResultCode, createResult, sendAction } from './common';

/**
 * 成员管理
 * @param event 事件上下文
 */
export const useMember = (event?: ActionContext) => {
  const valueEvent = resolveActionContext(event);
  const call = createActionCaller(valueEvent);

  const getGuildId = (guildId?: string) => guildId || (valueEvent as any).GuildId;

  /**
   * 获取成员信息
   * @param params.userId 用户 ID
   * @param params.guildId 服务器 ID（不传则使用事件上下文）
   */
  const info = async (params: { userId: string; guildId?: string }): Promise<Result<MemberInfo | null>> => {
    try {
      const results = await sendAction({
        action: 'member.info',
        payload: {
          event: valueEvent,
          BotId: valueEvent.BotId,
          target: resolveActionTarget(valueEvent),
          params: {
            userId: params.userId,
            guildId: getGuildId(params.guildId)
          }
        }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      if (result) {
        return createResult(ResultCode.Ok, translate('result.successfully.retrieved.member.information'), result.data ?? null);
      }

      return results[0] || createResult(ResultCode.Warn, translate('result.no.member.information.found'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.get.member.information'), null);
    }
  };

  /**
   * 获取成员列表
   * @param params.guildId 服务器 ID（不传则使用事件上下文）
   * @param params.pagination 分页参数
   */
  const list = async (params?: { guildId?: string; pagination?: PaginationParams }): Promise<Result<PaginatedResult<MemberInfo>>> => {
    const guildId = getGuildId(params?.guildId);

    if (!guildId) {
      return createResult(ResultCode.FailParams, translate('result.missing.guildid'), { Items: [] });
    }
    try {
      const results = await sendAction({
        action: 'member.list',
        payload: { event: valueEvent, BotId: valueEvent.BotId, target: resolveActionTarget(valueEvent), GuildId: guildId, params: params?.pagination }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      if (result) {
        if ((result.data === null || result.data === undefined)) { return createResult(ResultCode.Fail, translate('result.failed.to.get.member.list'), { Items: [] }); }

        return createResult(ResultCode.Ok, translate('result.successfully.retrieved.member.list'), result.data);
      }

      return results[0] || createResult(ResultCode.Warn, translate('result.no.member.list.found'), { Items: [] });
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.get.member.list'), { Items: [] });
    }
  };

  /**
   * 踢出成员
   */
  const kick = async (params: { userId: string; guildId?: string }): Promise<Result> => {
    const gid = getGuildId(params.guildId);

    if (!gid || !params.userId) {
      return createResult(ResultCode.FailParams, translate('result.missing.guildid.or.userid'), null);
    }
    try {
      const results = await sendAction({
        action: 'member.kick',
        payload: { event: valueEvent, BotId: valueEvent.BotId, target: resolveActionTarget(valueEvent), GuildId: gid, UserId: params.userId }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || results[0] || createResult(ResultCode.Warn, translate('result.kick.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.kick.member'), null);
    }
  };

  /**
   * 封禁成员
   */
  const ban = async (params: { userId: string; guildId?: string; reason?: string; duration?: number }): Promise<Result> => {
    const gid = getGuildId(params.guildId);

    if (!gid || !params.userId) {
      return createResult(ResultCode.FailParams, translate('result.missing.guildid.or.userid'), null);
    }
    try {
      const results = await sendAction({
        action: 'member.ban',
        payload: {
          event: valueEvent,
          BotId: valueEvent.BotId,
          target: resolveActionTarget(valueEvent),
          GuildId: gid,
          UserId: params.userId,
          params: { reason: params.reason, duration: params.duration }
        }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || results[0] || createResult(ResultCode.Warn, translate('result.ban.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.ban.member'), null);
    }
  };

  /**
   * 解封成员
   */
  const unban = async (params: { userId: string; guildId?: string }): Promise<Result> => {
    const gid = getGuildId(params.guildId);

    if (!gid || !params.userId) {
      return createResult(ResultCode.FailParams, translate('result.missing.guildid.or.userid'), null);
    }
    try {
      const results = await sendAction({
        action: 'member.unban',
        payload: { event: valueEvent, BotId: valueEvent.BotId, target: resolveActionTarget(valueEvent), GuildId: gid, UserId: params.userId }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || results[0] || createResult(ResultCode.Warn, translate('result.unban.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.unban.member'), null);
    }
  };

  /**
   * @deprecated 请使用 info
   */
  const information = (params: { userId: string }) => info(params);

  /**
   * 搜索成员
   * @param keyword 搜索关键字
   * @param guildId 服务器 ID（不传则使用事件上下文）
   * @param limit 返回数量限制
   */
  const search = async (params: { keyword: string; guildId?: string; limit?: number }): Promise<Result> => {
    const gid = getGuildId(params.guildId);

    if (!gid || !params.keyword) {
      return createResult(ResultCode.FailParams, translate('result.missing.guildid.or.keyword'), null);
    }
    try {
      const results = await sendAction({
        action: 'member.search',
        payload: {
          event: valueEvent,
          BotId: valueEvent.BotId,
          target: resolveActionTarget(valueEvent),
          GuildId: gid,
          params: { keyword: params.keyword, limit: params.limit }
        }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || results[0] || createResult(ResultCode.Warn, translate('result.member.search.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.search.members'), null);
    }
  };

  const member = {
    async profile(params: { guildId?: string; userId: string }): Promise<Result<ReturnType<typeof guildMemberProfile> | null>> {
      const guildId = params.guildId ?? valueEvent.GuildId;

      if (!guildId || !params.userId) { return createResult(ResultCode.FailParams, '缺少群或成员 ID', null); }
      const result = await info({ ...params, guildId });

      if (result.code !== ResultCode.Ok) { return createResult(result.code, result.message, null); }
      try {
        const channel = valueEvent.Platform === 'qq-bot' && resolveActionTarget(valueEvent)?.scope === 'channel';

        return createResult(ResultCode.Ok, 'member.profile', guildMemberProfile(valueEvent.Platform ?? '', result.data, guildId, params.userId, channel));
      } catch {
        return createResult(ResultCode.Fail, '成员信息不匹配', null);
      }
    },
    voiceMute(params: { guildId?: string; userId: string; enable: boolean }) {
      const guildId = params.guildId ?? valueEvent.GuildId;

      if (!guildId || !params.userId || typeof params.enable !== 'boolean') { return Promise.resolve(createResult(ResultCode.FailParams, '无效的语音禁言参数', null)); }

      return call('member.voice.mute', { ...params, guildId });
    },
    kickMany: (params: MessagingActionMap['member.kick.batch'][0]) => call('member.kick.batch', params),
    blacklist: (params: MessagingActionMap['member.blacklist.list'][0] = {}) => call('member.blacklist.list', params),
    updateBlacklist: (params: MessagingActionMap['member.blacklist.update'][0]) => call('member.blacklist.update', params),
    muteMany: (params: MessagingActionMap['member.mute.batch'][0]) => call('member.mute.batch', params),
    info,
    information,
    list,
    kick,
    ban,
    unban,
    search,

    /**
     * 禁言成员
     * @param userId 用户 ID
     * @param duration 禁言时长（秒），0 表示解除禁言
     * @param guildId 服务器 ID（不传则使用事件上下文）
     */
    async mute(params: { userId: string; duration: number; guildId?: string }): Promise<Result> {
      const gid = getGuildId(params.guildId);

      if (!gid || !params.userId) {
        return createResult(ResultCode.FailParams, translate('result.missing.guildid.or.userid'), null);
      }
      try {
        const results = await sendAction({
          action: 'member.mute',
          payload: {
            event: valueEvent,
            BotId: valueEvent.BotId,
            target: resolveActionTarget(valueEvent),
            GuildId: gid,
            UserId: params.userId,
            params: { duration: params.duration }
          }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        return result || results[0] || createResult(ResultCode.Warn, translate('result.mute.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.mute.member'), null);
      }
    },

    /**
     * 设置/取消管理员
     * @param userId 用户 ID
     * @param enable 是否设为管理员
     * @param guildId 服务器 ID（不传则使用事件上下文）
     */
    async admin(params: { userId: string; enable: boolean; guildId?: string }): Promise<Result> {
      const gid = getGuildId(params.guildId);

      if (!gid || !params.userId) {
        return createResult(ResultCode.FailParams, translate('result.missing.guildid.or.userid'), null);
      }
      try {
        const results = await sendAction({
          action: 'member.admin',
          payload: {
            event: valueEvent,
            BotId: valueEvent.BotId,
            target: resolveActionTarget(valueEvent),
            GuildId: gid,
            UserId: params.userId,
            params: { enable: params.enable }
          }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        return result || results[0] || createResult(ResultCode.Warn, translate('result.admin.set.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.set.admin'), null);
      }
    },

    /**
     * 设置成员名片/昵称
     * @param userId 用户 ID
     * @param card 名片内容，空字符串表示取消
     * @param guildId 服务器 ID（不传则使用事件上下文）
     */
    async card(params: { userId: string; card: string; guildId?: string }): Promise<Result> {
      const gid = getGuildId(params.guildId);

      if (!gid || !params.userId) {
        return createResult(ResultCode.FailParams, translate('result.missing.guildid.or.userid'), null);
      }
      try {
        const results = await sendAction({
          action: 'member.card',
          payload: {
            event: valueEvent,
            BotId: valueEvent.BotId,
            target: resolveActionTarget(valueEvent),
            GuildId: gid,
            UserId: params.userId,
            params: { card: params.card }
          }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        return result || results[0] || createResult(ResultCode.Warn, translate('result.card.set.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.set.member.card'), null);
      }
    },

    /**
     * 设置成员专属头衔
     * @param userId 用户 ID
     * @param title 头衔内容
     * @param guildId 服务器 ID（不传则使用事件上下文）
     * @param duration 有效期（秒），-1 表示永久
     */
    async title(params: { userId: string; title: string; guildId?: string; duration?: number }): Promise<Result> {
      const gid = getGuildId(params.guildId);

      if (!gid || !params.userId) {
        return createResult(ResultCode.FailParams, translate('result.missing.guildid.or.userid'), null);
      }
      try {
        const results = await sendAction({
          action: 'member.title',
          payload: {
            event: valueEvent,
            BotId: valueEvent.BotId,
            target: resolveActionTarget(valueEvent),
            GuildId: gid,
            UserId: params.userId,
            params: { title: params.title, duration: params.duration ?? -1 }
          }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        return result || results[0] || createResult(ResultCode.Warn, translate('result.title.set.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.set.member.title'), null);
      }
    }
  };

  return [member] as const;
};

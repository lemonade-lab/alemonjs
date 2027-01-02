import { socialContacts } from './social-contacts';
import { guildCapabilities, guildMemberProfile, memberMuteState } from './guild-management';
import { useMember } from './member';
import { translate } from '../../common/i18n.js';
import type { ActionContext, MessagingActionMap } from '../../types';
import { createActionCaller, resolveActionContext, resolveActionTarget } from './action-context';
import { GuildInfo, Result, ResultCode, createResult, sendAction } from './common';

/**
 * 服务器/公会管理
 * @param event 事件上下文
 */
export const useGuild = (event?: ActionContext) => {
  const valueEvent = resolveActionContext(event);
  const call = createActionCaller(valueEvent);

  /**
   * 获取服务器信息
   * @param guildId 服务器 ID（不传则使用事件上下文）
   */
  const info = async (params?: { guildId?: string }): Promise<Result<GuildInfo | null>> => {
    const gid = params?.guildId || (valueEvent as any).GuildId;

    if (!gid) {
      return createResult(ResultCode.FailParams, translate('result.missing.guildid'), null);
    }
    try {
      const results = await sendAction({
        action: 'guild.info',
        payload: { event: valueEvent, BotId: valueEvent.BotId, target: resolveActionTarget(valueEvent), GuildId: gid }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      if (result) {
        return createResult(ResultCode.Ok, translate('result.successfully.retrieved.guild.info'), result.data ?? null);
      }

      return results[0] || createResult(ResultCode.Warn, translate('result.no.guild.info.found'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.get.guild.info'), null);
    }
  };

  /**
   * 获取 Bot 加入的服务器列表
   */
  const list = async (): Promise<Result<GuildInfo[]>> => {
    try {
      const results = await sendAction({
        action: 'guild.list',
        payload: { event: valueEvent, BotId: valueEvent.BotId, target: resolveActionTarget(valueEvent) }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      if (result) {
        return createResult(ResultCode.Ok, translate('result.successfully.retrieved.guild.list'), result.data ?? []);
      }

      return results[0] || createResult(ResultCode.Warn, translate('result.no.guild.list.found'), []);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.get.guild.list'), []);
    }
  };

  const guild = {
    announcements: { list: (params: MessagingActionMap['guild.announcements.list'][0] = {}) => call('guild.announcements.list', params) },
    botInfo: async (params: MessagingActionMap['guild.bot.info'][0] = {}) => {
      const started = Date.now();
      const result = await call('guild.bot.info', params);
      const { Platform: platform, BotId: botId } = valueEvent;
      const data = result.data as { allowsProactiveMessages?: boolean; AllowProactiveMessages?: boolean } | undefined;
      const enabled = data?.allowsProactiveMessages ?? data?.AllowProactiveMessages;

      if (platform === 'qq-bot' && botId && params.guildId && result.code === ResultCode.Ok && typeof enabled === 'boolean') { socialContacts.recordPermission({ platform, botId }, params.guildId, enabled, started); }

      return result;
    },
    /** Read-only role and explicit grants. A route being registered is not a permission grant. */
    async botAccess() {
      const { Platform, BotId, GuildId } = valueEvent;
      const unknown = { verified: false, role: 'unknown', permissions: [] as { permission: string; authorized: boolean }[] };
      const target = resolveActionTarget(valueEvent);

      if (
        !Platform
        || !BotId
        || !GuildId
        || valueEvent.IsPrivate
        || (event?.BotId && event.BotId !== BotId)
        || (target && (target.scope === 'group' ? target.targetId !== GuildId : target.scope !== 'channel'))
      ) { return unknown; }
      if (Platform === 'qq-bot') {
        if (target?.scope !== 'group') { return unknown; }
        const result = await call('guild.bot.info', { guildId: GuildId });

        if (result.code !== ResultCode.Ok || !result.data?.userId) { return unknown; }
        const { role, adminPermissions } = result.data;
        const permissions = Array.isArray(adminPermissions)
          ? adminPermissions
              .filter(p => typeof p?.permission === 'string' && typeof p.authorized === 'boolean')
              .map(({ permission, authorized }) => ({ permission, authorized }))
          : [];

        return { verified: true, role: String(role || 'unknown'), permissions };
      }
      if (!['onebot', 'icqq', 'milky', 'telegram'].includes(Platform)) { return unknown; }
      const userId = Platform === 'onebot' && guildCapabilities(Platform).v12 ? BotId.slice(BotId.indexOf(':') + 1) : BotId;

      if (!userId) { return unknown; }
      const result = await useMember(valueEvent)[0].info({ userId, guildId: GuildId });

      if (result.code !== ResultCode.Ok) { return unknown; }
      try {
        const { role } = guildMemberProfile(Platform, result.data, GuildId, userId, true);

        return { ...unknown, verified: true, role };
      } catch {
        return unknown;
      }
    },
    async capabilities() {
      const features = guildCapabilities(valueEvent.Platform ?? '');

      if (!features.v12 && valueEvent.Platform !== 'telegram') { return features; }
      const live = await call('guild.capabilities', { guildId: valueEvent.GuildId });

      if (!features.v12) { return { ...features, muteAll: live.code === ResultCode.Ok && live.data?.muteAll === true }; }

      return { ...features, rename: live.code === ResultCode.Ok && live.data?.rename === true };
    },
    async muteState(params: MessagingActionMap['guild.mute.get'][0] = {}): Promise<Result<MessagingActionMap['guild.mute.get'][1]>> {
      if (guildCapabilities(valueEvent.Platform ?? '').muteState !== 'derived') { return call('guild.mute.get', params); }
      const guildId = params.guildId ?? valueEvent.GuildId;

      if (!guildId) { return createResult(ResultCode.FailParams, '缺少群 ID', null); }
      const result = await useMember(valueEvent)[0].list({ guildId });

      if (result.code !== ResultCode.Ok) { return createResult(result.code, result.message, null); }
      try {
        return createResult(ResultCode.Ok, 'guild.mute.get', memberMuteState(result.data, guildId));
      } catch {
        return createResult(ResultCode.Fail, '无法核实完整的成员禁言时间', null);
      }
    },
    info,
    list,

    /**
     * 更新服务器/群设置
     * @param params.name 新名称
     * @param guildId 服务器 ID（不传则使用事件上下文）
     */
    async update(params: { name?: string; guildId?: string }): Promise<Result> {
      const gid = params.guildId || (valueEvent as any).GuildId;

      if (!gid) {
        return createResult(ResultCode.FailParams, translate('result.missing.guildid'), null);
      }
      try {
        const results = await sendAction({
          action: 'guild.update',
          payload: { event: valueEvent, BotId: valueEvent.BotId, target: resolveActionTarget(valueEvent), GuildId: gid, params: { name: params.name } }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        return result || results[0] || createResult(ResultCode.Warn, translate('result.update.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.update.guild'), null);
      }
    },

    /**
     * 退出服务器/群
     * @param guildId 服务器 ID（不传则使用事件上下文）
     * @param isDismiss 是否解散（仅群主有效）
     */
    async leave(params?: { guildId?: string; isDismiss?: boolean }): Promise<Result> {
      const gid = params?.guildId || (valueEvent as any).GuildId;

      if (!gid) {
        return createResult(ResultCode.FailParams, translate('result.missing.guildid'), null);
      }
      try {
        const started = Date.now();
        const results = await sendAction({
          action: 'guild.leave',
          payload: {
            event: valueEvent,
            BotId: valueEvent.BotId,
            target: resolveActionTarget(valueEvent),
            GuildId: gid,
            params: { isDismiss: params?.isDismiss }
          }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        if (result && result.data !== false && valueEvent.Platform && valueEvent.BotId) { socialContacts.recordRemoval({ platform: valueEvent.Platform, botId: valueEvent.BotId }, { scope: 'group', id: gid }, started); }

        return result || results[0] || createResult(ResultCode.Warn, translate('result.leave.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.leave.guild'), null);
      }
    },

    /**
     * 全员禁言/解除全员禁言
     * @param enable 是否开启全员禁言
     * @param guildId 服务器 ID（不传则使用事件上下文）
     */
    async mute(params: { enable: boolean; guildId?: string }): Promise<Result> {
      const gid = params.guildId || (valueEvent as any).GuildId;

      if (!gid) {
        return createResult(ResultCode.FailParams, translate('result.missing.guildid'), null);
      }
      try {
        const results = await sendAction({
          action: 'guild.mute',
          payload: { event: valueEvent, BotId: valueEvent.BotId, target: resolveActionTarget(valueEvent), GuildId: gid, params: { enable: params.enable } }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        return result || results[0] || createResult(ResultCode.Warn, translate('result.mute.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.mute.guild'), null);
      }
    }
  };

  return [guild] as const;
};

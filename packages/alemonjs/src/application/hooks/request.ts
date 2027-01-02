import { guildRequestDetails } from './guild-management';
import { translate } from '../../common/i18n.js';
import type { ActionContext, MessagingActionMap } from '../../types';
import { createActionCaller, resolveActionContext } from './action-context';
import { Result, ResultCode, createResult, sendAction } from './common';

// Invitations addressed to this bot are distinct from join requests
// submitted by a member, including Milky invited_join_request events.
export function socialRequestDetails(event: Record<string, any>) {
  const raw = event.value ?? {};
  const tag = String(event.tag ?? event._tag ?? '');
  const friend = event.name === 'private.friend.add';
  const invitation = event.name === 'private.guild.add' && (raw.sub_type === 'invite' || tag === 'milky.group_invitation');

  if (!friend && !invitation) { return; }
  if (event.Platform === 'onebot' && !raw.flag && !tag.startsWith('REQUEST_')) { return; }
  const data = raw.data ?? raw;
  const flag = String(raw.flag || (friend ? data.initiator_uid : data.invitation_seq) || event.MessageId || '');

  if (!flag) { return; }

  return {
    kind: friend ? ('friend' as const) : ('invitation' as const),
    flag,
    userId: String(event.UserId ?? data.initiator_id ?? data.user_id ?? ''),
    groupId: String(data.group_id ?? event.GuildId ?? event.ChannelId ?? ''),
    filtered: !!data.is_filtered
  };
}

/**
 * 请求处理（好友请求、入群请求等）
 */
export const useRequest = (context?: ActionContext) => {
  const event = resolveActionContext(context);
  const call = createActionCaller(event);
  /**
   * 处理好友请求
   * @param flag 请求标识
   * @param approve 是否同意
   * @param remark 备注（同意时有效）
   */
  const friend = async (params: { flag: string; approve: boolean; filtered?: boolean; remark?: string }): Promise<Result> => {
    if (!params.flag) {
      return createResult(ResultCode.FailParams, translate('result.missing.flag'), null);
    }
    try {
      const results = await sendAction({
        action: 'request.friend',
        payload: {
          event,
          BotId: event.BotId,
          params: { flag: params.flag, approve: params.approve, remark: params.remark, ...(params.filtered !== undefined ? { filtered: params.filtered } : {}) }
        }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || results[0] || createResult(ResultCode.Warn, translate('result.friend.request.handling.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.handle.friend.request'), null);
    }
  };

  /**
   * 处理加群/加服务器请求
   * @param flag 请求标识
   * @param subType 请求子类型（如 add / invite）
   * @param approve 是否同意
   * @param reason 拒绝理由（拒绝时有效）
   */
  const guild = async (params: { flag: string; subType: string; guildId?: string; filtered?: boolean; approve: boolean; reason?: string }): Promise<Result> => {
    if (!params.flag || !params.subType) {
      return createResult(ResultCode.FailParams, translate('result.missing.flag.or.subtype'), null);
    }
    try {
      const results = await sendAction({
        action: 'request.guild',
        payload: {
          event,
          BotId: event.BotId,
          params: {
            flag: params.flag,
            subType: params.subType,
            approve: params.approve,
            reason: event.Platform === 'douyin' ? '' : params.reason,
            ...(params.guildId || event.GuildId ? { guildId: params.guildId || event.GuildId } : {}),
            ...(params.filtered !== undefined ? { filtered: params.filtered } : {})
          }
        }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || results[0] || createResult(ResultCode.Warn, translate('result.guild.request.handling.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.handle.guild.request'), null);
    }
  };

  const request = {
    details: () => guildRequestDetails(event),
    list: (params: MessagingActionMap['request.guild.list'][0] = {}) => call('request.guild.list', params),
    decide: (params: MessagingActionMap['request.guild.decide'][0]) => call('request.guild.decide', params),
    policies: {
      list: (params: MessagingActionMap['request.policy.list'][0] = {}) => call('request.policy.list', params),
      create: (params: MessagingActionMap['request.policy.create'][0]) => call('request.policy.create', params),
      update: (params: MessagingActionMap['request.policy.update'][0]) => call('request.policy.update', params),
      delete: (id: string) => call('request.policy.delete', { id }),
      execute: (id: string) => call('request.policy.execute', { id }),
      updateWhitelist: (params: MessagingActionMap['request.policy.whitelist'][0]) => call('request.policy.whitelist', params)
    },
    friend,
    invitation: (params: { flag: string; guildId: string; approve: boolean }) => event.Platform === 'milky' ? call('request.guild.invitation', params) : guild({ ...params, subType: 'invite' }),
    guild
  };

  return [request] as const;
};

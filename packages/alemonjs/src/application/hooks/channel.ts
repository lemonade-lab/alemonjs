import { translate } from '../../common/i18n.js';
import type { ActionContext } from '../../types';
import { ChannelInfo, EventKeys, Events, Result, ResultCode, createResult, sendAction } from './common';
import { resolveActionContext, resolveActionTarget } from './action-context';

/**
 * 频道管理
 * @param event 事件上下文
 */
export const useChannel = <T extends EventKeys>(event?: Events[T] | ActionContext) => {
  const valueEvent = resolveActionContext(event as ActionContext | undefined);
  const target = (channelId?: string) =>
    resolveActionTarget(valueEvent) ?? (channelId ? { scope: 'channel' as const, targetId: channelId, BotId: valueEvent.BotId } : undefined);

  /**
   * 获取频道信息
   * @param channelId 频道 ID（不传则使用事件上下文）
   */
  const info = async (params?: { channelId?: string }): Promise<Result<ChannelInfo | null>> => {
    const cid = params?.channelId || (valueEvent as any).ChannelId;

    if (!cid) {
      return createResult(ResultCode.FailParams, translate('result.missing.channelid'), null);
    }
    try {
      const results = await sendAction({
        action: 'channel.info',
        payload: { event: valueEvent, ChannelId: cid, ...(target(cid) && { target: target(cid) }) }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      if (result) {
        return createResult(ResultCode.Ok, translate('result.successfully.retrieved.channel.info'), result.data ?? null);
      }

      return createResult(ResultCode.Warn, translate('result.no.channel.info.found'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.get.channel.info'), null);
    }
  };

  /**
   * 获取频道列表
   * @param guildId 服务器 ID（不传则使用事件上下文）
   */
  const list = async (params?: { guildId?: string }): Promise<Result<ChannelInfo[]>> => {
    const gid = params?.guildId || (valueEvent as any).GuildId;

    if (!gid) {
      return createResult(ResultCode.FailParams, translate('result.missing.guildid'), []);
    }
    try {
      const results = await sendAction({
        action: 'channel.list',
        payload: { event: valueEvent, GuildId: gid }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      if (result) {
        return createResult(ResultCode.Ok, translate('result.successfully.retrieved.channel.list'), result.data ?? []);
      }

      return createResult(ResultCode.Warn, translate('result.no.channel.list.found'), []);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.get.channel.list'), []);
    }
  };

  /**
   * 创建频道
   */
  const create = async (params: { name: string; type?: string; parentId?: string; guildId?: string }): Promise<Result<ChannelInfo | null>> => {
    const gid = params.guildId || (valueEvent as any).GuildId;

    if (!gid) {
      return createResult(ResultCode.FailParams, translate('result.missing.guildid'), null);
    }
    try {
      const results = await sendAction({
        action: 'channel.create',
        payload: { event: valueEvent, GuildId: gid, params: { name: params.name, type: params.type, parentId: params.parentId } }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result
        ? createResult(ResultCode.Ok, translate('result.channel.created'), result.data ?? null)
        : createResult(ResultCode.Warn, translate('result.create.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.create.channel'), null);
    }
  };

  /**
   * 更新频道
   */
  const update = async (params: { channelId: string; name?: string; topic?: string; position?: number }): Promise<Result> => {
    if (!params.channelId) {
      return createResult(ResultCode.FailParams, translate('result.missing.channelid'), null);
    }
    try {
      const results = await sendAction({
        action: 'channel.update',
        payload: {
          event: valueEvent,
          ChannelId: params.channelId,
          ...(target(params.channelId) && { target: target(params.channelId) }),
          params: { name: params.name, topic: params.topic, position: params.position }
        }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || createResult(ResultCode.Warn, translate('result.update.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.update.channel'), null);
    }
  };

  /**
   * 删除频道
   */
  const remove = async (params: { channelId: string }): Promise<Result> => {
    if (!params.channelId) {
      return createResult(ResultCode.FailParams, translate('result.missing.channelid'), null);
    }
    try {
      const results = await sendAction({
        action: 'channel.delete',
        payload: { event: valueEvent, ChannelId: params.channelId, ...(target(params.channelId) && { target: target(params.channelId) }) }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || createResult(ResultCode.Warn, translate('result.delete.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.delete.channel'), null);
    }
  };

  const channel = {
    createText(params: { guildId: string; name: string }) {
      if (valueEvent.Platform !== 'discord' && valueEvent.Platform !== 'kook')
        return Promise.resolve(createResult(ResultCode.Warn, '不支持创建文字频道', null));
      return create({ ...params, type: valueEvent.Platform === 'discord' ? '0' : '1' });
    },
    info,
    list,
    create,
    update,
    delete: remove
  };

  return [channel] as const;
};

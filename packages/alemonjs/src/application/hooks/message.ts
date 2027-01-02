import { hasControlCharacter } from '../../common/control-character.js';
import { deliverMedia, sendDeferredControls, inspectMessageMedia, MediaPreparationError, needsMediaPreparation } from '../media.js';
import type { DeliveryStrategy, MediaSendResult, MediaResource } from '../../types/media-resource.js';
import { translate } from '../../common/i18n.js';
import { trackRuntimeTask } from '../../common/runtime-scope.js';
import { runWithTyping, type TypingOptions } from '../typing.js';
import type { ActionContext, OutgoingMessage, MessageDelivery, MessagingActionMap } from '../../types';
import { createActionCaller, resolveActionContext, resolveActionTarget } from './action-context';
import { logger } from '../../common/logger.js';
import {
  DataEnums,
  EventKeys,
  Events,
  Format,
  Result,
  ResultCode,
  createResult,
  getCurrentEvent,
  markEventSendAttempt,
  markEventSendFailure,
  recordEventSendResults,
  sendAction
} from './common';

/**
 * 消息处理
 * @param event
 * @returns
 */
export const useMessage = <T extends EventKeys>(event?: Events[T] | ActionContext) => {
  const valueEvent = resolveActionContext(event) as Events[T];
  const call = createActionCaller(valueEvent);
  const traceEvent = (event ?? getCurrentEvent() ?? valueEvent) as Events[T];

  /**
   * 消息参数类型
   */
  type MessageParams = MessageDelivery & {
    /** Format delivery only. Omit for automatic lossless conversion. */
    strategy?: DeliveryStrategy;
    format?: Format | DataEnums[];
    content?: OutgoingMessage;
  };

  /**
   * 将 format 参数解析为 DataEnums[]
   */
  const resolveFormat = (params: MessageParams): DataEnums[] => {
    if (params.format instanceof Format) {
      return params.format.value;
    }

    return params.format;
  };

  /**
   * 发送消息（内部方法，兼容旧API）
   * @param val
   * @returns
   */
  const sendRaw = async (val: DataEnums[], replyId?: string, options?: MessageDelivery & { strategy?: DeliveryStrategy }): Promise<MediaSendResult[]> => {
    if (!val || val.length === 0) {
      return [createResult(ResultCode.FailParams, translate('result.invalid.val.val.must.be.a.non.empty.array'), null)];
    }
    markEventSendAttempt(traceEvent);
    let resources: MediaResource[] = [];

    try {
      const { strategy: _strategy, ...deliveryOptions } = options ?? {};
      const submit = (format: DataEnums[]) => sendAction({
          action: 'message.send',
          payload: {
            event: valueEvent,
            BotId: options?.target?.BotId ?? valueEvent.BotId,
            target: options?.target ?? resolveActionTarget(valueEvent),
            params: {
              ...deliveryOptions,
              format,
              replyId
            }
          }
        });
      const { prepared, result }
        = needsMediaPreparation(val, valueEvent.Platform) || options?.strategy !== undefined
          ? await deliverMedia(val, valueEvent, options?.target ?? resolveActionTarget(valueEvent), options?.strategy, submit)
          : { prepared: { resources: [], delivery: undefined, controls: undefined }, result: await submit(val) };

      resources = prepared.resources;
      const controls = await sendDeferredControls(valueEvent.Platform, val, prepared.controls, result, submit);
      const results: MediaSendResult[] = (Array.isArray(result) ? result : [result]).map(item => prepared.delivery
          ? {
              ...item,
              delivery: prepared.delivery,
              ...(prepared.resources.length && { media: { stage: 'send', ...(item as MediaSendResult).media, resources: prepared.resources } })
            }
          : item
      );

      results.push(...controls);
      recordEventSendResults(results, traceEvent);

      // 结果不含 Ok（适配器未处理当前事件返回空数组，或平台发送失败）时打 WARN，
      // 调用方应以返回值 code 判断成败，而非 try/catch
      if (results.length === 0 || results.every(item => item?.code !== ResultCode.Ok)) {
        const tag = (valueEvent as any)?._tag ?? 'unknown';
        const codes = results.length > 0 ? results.map(item => item?.code).join(', ') : 'empty';
        const message = results[0]?.message ?? '';

        logger.warn(`[send] 消息发送未成功 (tag: ${tag}, code: ${codes}) ${message}`);
      }

      return results;
    } catch (error) {
      markEventSendFailure(error, traceEvent);
      if (error instanceof MediaPreparationError) {
        return [
          {
            ...createResult(ResultCode.Fail, error.message, null),
            media: { stage: 'prepare', reason: error.reason, resources: error.resources, failure: error.failure }
          }
        ];
      }
      if (resources.length) {
        return [
          { ...createResult(ResultCode.Fail, 'Media was prepared but message sending failed', null), media: { stage: 'send', resources, failure: error } }
        ];
      }
      throw error;
    }
  };

  const lightweight = {
    /** A normalized reference, never an implicit fallback to the trigger message. */
    replyReference() {
      const ctx = valueEvent as ActionContext;
      const valid = (id: unknown) => typeof id === 'string' && id.length <= 512 && /^[^\s\x7f]+$/.test(id) && !hasControlCharacter(id) && !['0', 'undefined', 'null'].includes(id);

      if (!valid(ctx.ReplyId) || ctx.ReplyId === ctx.MessageId) { return null; }

      return { messageId: ctx.ReplyId, userId: valid(ctx.ReplyUserId) ? ctx.ReplyUserId : undefined };
    },
    /** Inspect a Format without uploading resources or sending messages. */
    inspect(format: Format | DataEnums[], options: Pick<MessageParams, 'strategy' | 'target'> = {}) {
      return inspectMessageMedia(
        format instanceof Format ? format.value : format,
        valueEvent,
        options.target ?? resolveActionTarget(valueEvent),
        options.strategy
      );
    },
    /** Explicitly reply to the author of a group message in a private conversation. */
    replyPrivately(params: Omit<MessageParams, 'target' | 'replyId' | 'eventId' | 'wakeup'>): Promise<MediaSendResult[]> {
      const source: ActionContext = valueEvent;

      if (resolveActionTarget(source)?.scope !== 'group' || !source.UserId || !source.MessageId) {
        return Promise.resolve([createResult(ResultCode.FailParams, 'A group message with an author is required', null)]);
      }

      return lightweight.send({ ...params, target: { scope: 'c2c', targetId: source.UserId, BotId: source.BotId }, replyId: source.MessageId });
    },
    /** Keep input notifications alive for an explicitly awaited business task. */
    withTyping: <R>(task: () => Promise<R>, options?: TypingOptions) => runWithTyping(duration => call('message.typing', { duration }), task, options),
    typing: (params: MessagingActionMap['message.typing'][0] = {}) => call('message.typing', params),
    stream: (params: MessagingActionMap['message.stream'][0]) => call('message.stream', params),
    /**
     * 发送消息
     * @param params 消息参数或 DataEnums 数组
     */
    send(params?: MessageParams | DataEnums[]): Promise<MediaSendResult[]> {
      if (Array.isArray(params)) {
        return sendRaw(params.length > 0 ? params : []);
      }

      if (params?.content) {
        markEventSendAttempt(traceEvent);

        return sendAction({
          action: 'message.send',
          payload: { event: valueEvent, BotId: params.target?.BotId ?? valueEvent.BotId, target: params.target ?? resolveActionTarget(valueEvent), params }
        })
          .then(results => {
            recordEventSendResults(results, traceEvent);

            return results;
          })
          .catch(error => {
            markEventSendFailure(error, traceEvent);
            throw error;
          });
      }

      return sendRaw(params ? resolveFormat(params) : [], params?.replyId, params);
    },

    /**
     * 删除消息
     * @param params.messageId 消息 ID，不传则删除触发消息
     */
    async delete(params?: { messageId?: string }): Promise<Result> {
      const targetId = params?.messageId || valueEvent.MessageId;

      if (!targetId) {
        return createResult(ResultCode.FailParams, translate('result.missing.messageid'), null);
      }
      try {
        const results = await sendAction({
          action: 'message.delete',
          payload: {
            MessageId: targetId,
            ChannelId: (valueEvent as any).ChannelId,
            event: valueEvent,
            BotId: valueEvent.BotId,
            target: resolveActionTarget(valueEvent)
          }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        return result || results[0] || createResult(ResultCode.Warn, translate('result.delete.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.delete.message'), null);
      }
    },

    /**
     * 编辑消息
     * @param params 编辑参数
     */
    async edit(params: { format: Format | DataEnums[]; messageId?: string }): Promise<Result> {
      const targetId = params.messageId || valueEvent.MessageId;
      const channelId = (valueEvent as any).ChannelId;

      if (!targetId || !channelId) {
        return createResult(ResultCode.FailParams, translate('result.missing.messageid.or.channelid'), null);
      }
      try {
        const val = params.format instanceof Format ? params.format.value : params.format;
        const results = await sendAction({
          action: 'message.edit',
          payload: {
            event: valueEvent,
            BotId: valueEvent.BotId,
            target: resolveActionTarget(valueEvent),
            ChannelId: channelId,
            MessageId: targetId,
            params: { format: val }
          }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        return result || results[0] || createResult(ResultCode.Warn, translate('result.edit.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.edit.message'), null);
      }
    },

    /**
     * 置顶消息
     * @param params.messageId 消息 ID，不传则置顶触发消息
     */
    async pin(params?: { messageId?: string }): Promise<Result> {
      const targetId = params?.messageId || valueEvent.MessageId;
      const channelId = (valueEvent as any).ChannelId;

      if (!targetId || !channelId) {
        return createResult(ResultCode.FailParams, translate('result.missing.messageid.or.channelid'), null);
      }
      try {
        const results = await sendAction({
          action: 'message.pin',
          payload: { event: valueEvent, BotId: valueEvent.BotId, target: resolveActionTarget(valueEvent), ChannelId: channelId, MessageId: targetId }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        return result || results[0] || createResult(ResultCode.Warn, translate('result.pin.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.pin.message'), null);
      }
    },

    /**
     * 取消置顶消息
     * @param params.messageId 消息 ID，不传则取消置顶触发消息
     */
    async unpin(params?: { messageId?: string }): Promise<Result> {
      const targetId = params?.messageId || valueEvent.MessageId;
      const channelId = (valueEvent as any).ChannelId;

      if (!targetId || !channelId) {
        return createResult(ResultCode.FailParams, translate('result.missing.messageid.or.channelid'), null);
      }
      try {
        const results = await sendAction({
          action: 'message.unpin',
          payload: { event: valueEvent, BotId: valueEvent.BotId, target: resolveActionTarget(valueEvent), ChannelId: channelId, MessageId: targetId }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        return result || results[0] || createResult(ResultCode.Warn, translate('result.unpin.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.unpin.message'), null);
      }
    },

    /**
     * 获取消息详情
     * @param params.messageId 消息 ID
     */
    async get(params?: { messageId?: string }): Promise<Result> {
      const targetId = params?.messageId || valueEvent.MessageId;

      if (!targetId) {
        return createResult(ResultCode.FailParams, translate('result.missing.messageid'), null);
      }
      try {
        const results = await sendAction({
          action: 'message.get',
          payload: { event: valueEvent, BotId: valueEvent.BotId, ChannelId: valueEvent.ChannelId, target: resolveActionTarget(valueEvent), MessageId: targetId }
        });
        const result = results.find(item => item.code === ResultCode.Ok);

        return result || results[0] || createResult(ResultCode.Warn, translate('result.get.message.not.supported.or.failed'), null);
      } catch {
        return createResult(ResultCode.Fail, translate('result.failed.to.get.message'), null);
      }
    }
  };

  for (const key of Object.keys(lightweight)) {
    const original = lightweight[key];

    lightweight[key] = (...args: unknown[]) => trackRuntimeTask(original(...args), false);
  }

  return [lightweight] as const;
};

/**
 * 废弃，请使用 useMessage
 * @deprecated
 * @param event
 * @returns
 */
export const useSend = <T extends EventKeys>(event?: Events[T]) => {
  const [message] = useMessage(event);
  const send = (...val: DataEnums[]) => {
    return message.send(val);
  };

  return send;
};

/**
 * 废弃，请使用 useMessage
 * @deprecated
 * @param event
 * @returns
 */
export const useSends = <T extends EventKeys>(event?: Events[T]) => {
  const [message] = useMessage(event);

  return [message.send] as const;
};

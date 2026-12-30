import { translate } from '../../common/i18n.js';
import { deliverMedia, sendDeferredControls, needsMediaPreparation } from '../media.js';
import { type ActionTarget, DataEnums, OnDataFormatFunc } from '../../types/index.js';
import { ResultCode } from '../../common/variable.js';
import { sendAction } from '../runtime/cbp/processor/actions.js';
import { createResult, Result } from '../../common/index.js';
import { Format } from './message-format';
import { logger } from '../../common/logger.js';
import { getCurrentEvent, markEventSendAttempt, markEventSendFailure, recordEventSendResults } from '../runtime/hook-event-context.js';
import { trackMediaTask } from '../../common/media-event.js';

// The old helpers encode the scope in the ID. Preserve opaque IDs for other adapters.
function sendDirect(...args: Parameters<typeof sendDirectRequest>) {
  return trackMediaTask(sendDirectRequest(...args));
}
async function sendDirectRequest(
  format: Format | DataEnums[],
  destination: ActionTarget | string,
  submit: (items: DataEnums[]) => Promise<Result[]>,
  BotId?: string,
  legacyScope?: 'channel' | 'direct'
) {
  const items = Array.isArray(format) ? format : format.value;
  const event = getCurrentEvent();
  const bot = typeof destination === 'string' ? BotId : destination.BotId;
  const platform = !bot || bot === event?.BotId ? event?.Platform : undefined;
  if (!needsMediaPreparation(items, platform)) return submit(items);
  let target: ActionTarget;
  if (typeof destination === 'string') {
    const match = /^(GROUP|C2C):(.+)$/.exec(destination);
    if (match) target = { scope: match[1] === 'GROUP' ? 'group' : 'c2c', targetId: match[2], BotId };
    else if (platform && legacyScope && platform !== 'qq-bot') target = { scope: legacyScope, targetId: destination, BotId: bot ?? event?.BotId };
    else return submit(items);
  } else target = destination;
  const context = { BotId: target.BotId ?? event?.BotId, Platform: platform };
  const { prepared, result } = await deliverMedia(items, context, target, undefined, submit);
  return result.concat(await sendDeferredControls(platform, items, prepared.controls, result, submit));
}

/**
 * 创建数据格式。
 * @param {...DataEnums[]} data - 要格式化的数据。
 * @returns {DataEnums[]} - 返回格式化后的数据数组。
 * @throws {Error} - 如果 data 无效，抛出错误。
 * @deprecated 废弃，请使用 Format
 */
export const format: OnDataFormatFunc = (...data) => {
  if (!data || data.length === 0) {
    logger.error({
      code: ResultCode.FailParams,
      message: 'Invalid data: data cannot be empty',
      data: null
    });
    throw new Error('Invalid data: data cannot be empty');
  }

  return data;
};

global.format = format;

/**
 * 创建数据格式。
 * @param {...DataEnums[]} data - 要格式化的数据。
 * @returns {DataEnums[]} - 返回格式化后的数据数组。
 * @throws {Error} - 如果 data 无效，抛出错误。
 * @deprecated 废弃，请使用 format
 */
export const createDataFormat = format;

/**
 * 主动消息 API
 */
export class MessageDirect {
  static create() {
    return new MessageDirect();
  }

  /**
   * 发送到频道
   * @param params
   */
  async sendToChannel(params: { SpaceId: string; format: Format | DataEnums[]; replyId?: string; BotId?: string }) {
    if (!params.SpaceId || typeof params.SpaceId !== 'string') {
      logger.error({
        code: ResultCode.FailParams,
        message: 'Invalid SpaceId: SpaceId must be a string',
        data: null
      });
      throw new Error('Invalid SpaceId: SpaceId must be a string');
    }

    markEventSendAttempt();

    try {
      const results = await sendDirect(
        params.format,
        params.SpaceId,
        format =>
          sendAction({
            action: 'message.send.channel',
            payload: {
              ChannelId: params.SpaceId,
              BotId: params.BotId,
              params: {
                format,
                replyId: params?.replyId
              }
            }
          }),
        params.BotId,
        'channel'
      );

      recordEventSendResults(results, undefined);

      return results;
    } catch (error) {
      markEventSendFailure(error);
      throw error;
    }
  }

  /**
   * 私信
   * @param params
   */
  async sendToUser(params: { OpenID: string; format: Format | DataEnums[]; BotId?: string }) {
    if (!params.OpenID || typeof params.OpenID !== 'string') {
      logger.error({
        code: ResultCode.FailParams,
        message: 'Invalid OpenID: OpenID must be a string',
        data: null
      });
      throw new Error('Invalid OpenID: OpenID must be a string');
    }

    markEventSendAttempt();

    try {
      const results = await sendDirect(
        params.format,
        params.OpenID,
        format =>
          sendAction({
            action: 'message.send.user',
            payload: {
              UserId: params.OpenID,
              BotId: params.BotId,
              params: {
                format
              }
            }
          }),
        params.BotId,
        'direct'
      );

      recordEventSendResults(results, undefined);

      return results;
    } catch (error) {
      markEventSendFailure(error);
      throw error;
    }
  }

  /**
   * Send to an explicitly scoped destination. Prefer this for group/C2C
   * platforms where the destination identifier is not a channel or user ID.
   */
  async sendToTarget(params: {
    target: { scope: 'group' | 'c2c' | 'channel' | 'direct'; targetId: string; BotId?: string };
    format: Format | DataEnums[];
    replyId?: string;
  }) {
    if (!params.target?.targetId) {
      throw new Error('Invalid targetId: targetId must be a non-empty string');
    }

    markEventSendAttempt();

    try {
      const results = await sendDirect(params.format, params.target, format =>
        sendAction({
          action: 'message.send.target',
          payload: {
            target: params.target,
            params: {
              format,
              replyId: params.replyId
            }
          }
        })
      );

      recordEventSendResults(results, undefined);

      return results;
    } catch (error) {
      markEventSendFailure(error);
      throw error;
    }
  }
}

/**
 * 向指定频道发送消息。
 * @param {string} SpaceId - 空间ID，可能是服务器ID、频道ID、群ID、聊天ID，或者是复合ID。总之，是框架给指定空间的唯一标识。也就是说，不能使用ChannelId作为该参数。
 * @param {DataEnums[]} data - 要发送的数据。
 * @throws {Error} - 如果 SpaceId 无效或发送失败，抛出错误。
 * @deprecated 废弃，推荐使用 MessageDirect.create().sendToChannel()
 */
export const sendToChannel = (SpaceId: string, data: DataEnums[]) => {
  return MessageDirect.create().sendToChannel({ SpaceId, format: data, replyId: undefined });
};

/**
 * 向指定用户发送消息。
 * @param {string} OpenID - 开放ID，可能是用户ID、聊天ID，或是复合ID。总之，是框架给指定用户的唯一标识。也就说，不能使用UserId作为该参数。
 * @param {DataEnums[]} data - 要发送的数据。
 * @throws {Error} - 如果 user_id 无效或发送失败，抛出错误。
 * @deprecated 废弃，推荐使用 MessageDirect.create().sendToUser()
 */
export const sendToUser = (OpenID: string, data: DataEnums[]) => {
  return MessageDirect.create().sendToUser({ OpenID, format: data });
};

type IntentResult = {
  // 仅允许bol和int类型作为意图值
  [key: string]: boolean | number;
  // 定义框架必须告知开发者的意图
  // 1. 图片相关
  // 图片发送最大数量。为0则禁止发送图片
  maxImageCount?: number;
  // 图片发送最大大小。单位：字节。为0则禁止发送图片
  maxImageSize?: number;
  // 2. 文字相关
  // 文字发送最大长度。为0则禁止发送文字
  maxTextLength?: number;
  // 3. markdown相关
  // markdown发送最大长度。为0则禁止发送markdown
  maxMarkdownLength?: number;
  // markdown 是否允许发送link
  allowMarkdownLink?: boolean;
  // markdown 是否允许发送图片
  allowMarkdownImage?: boolean;
  // markdown 是否允许发送mention
  allowMarkdownMention?: boolean;
  // 4. 文件相关
  // 文件发送最大数量。为0则禁止发送文件
  maxFileCount?: number;
  // 文件发送最大大小。单位：字节。为0则禁止发送文件
  maxFileSize?: number;
  // 5. 视频相关
  // 视频发送最大数量。为0则禁止发送视频
  maxVideoCount?: number;
  // 视频发送最大大小。单位：字节。为0则禁止发送视频
  maxVideoSize?: number;
  // 6. 平台组件相关
  // 是否允许发送按钮
  allowButton?: boolean;
  // 7. 组合拳
  // 是否允许图文混合发送
  allowMixImageText?: boolean;
  // 是否允许markdown与按钮混合发送
  allowMixMarkdownButton?: boolean;
};

/**
 * 得到消息意图。
 * 用于多平台下的降级消费。
 * @deprecated 试验性功能，请勿使用
 * @param event
 * @param data
 * @returns
 */
export const getMessageIntent = async (): Promise<Result<IntentResult>> => {
  const results = await sendAction({
    action: 'message.intent',
    payload: {}
  });

  return createResult(ResultCode.Ok, translate('result.retrieved.successfully'), results[0]?.data ?? null);
};

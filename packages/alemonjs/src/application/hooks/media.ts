import { logger } from '../../common/logger.js';
import { mediaGCPolicy } from '../../platform/media-policy.js';
import { effectiveCapabilities } from '../media-matrix.js';
import { deliveryStats, Media, validateMediaSource } from '../media.js';
import type { MediaErrorCode, MediaCapabilities, MediaQuota, MediaSourceInput, MediaUsage, MediaResource } from '../../types/media-resource.js';
import { translate } from '../../common/i18n.js';
import type { ActionContext, MessagingActionMap, MediaReceipt, MessageDelivery } from '../../types';
import { createActionCaller, resolveActionContext, resolveActionTarget } from './action-context';
import { ActionTarget } from '../../types';
import { Result, ResultCode, createResult, sendAction } from './common';

let warned = false;

/**
 * 媒体管理（图片/音频/视频/文件）
 * @param event 事件上下文
 */
export const useMedia = (event?: ActionContext) => {
  if (!warned && process.env.NODE_ENV === 'development') {
    warned = true;
    logger.warn(
      '[Media] useMedia 仅供框架内部临时使用，不保证素材或链接持续可用。主动上传也参与 GC，事件结束后可能被回收。请自行保留原图，勿将 Hook 当作持久化存储桶。'
    );
  }
  const valueEvent = resolveActionContext(event);
  const call = createActionCaller(valueEvent);

  type MediaType = 'image' | 'audio' | 'video' | 'file';
  type MediaTarget = ActionTarget;
  type MediaParams = MessageDelivery & {
    type: MediaType;
    url?: string;
    data?: string;
    filePath?: string;
    fileId?: string;
    name?: string;
    content?: string;
  };

  type UploadParams = Omit<MediaParams, keyof MessageDelivery | 'content'> & { target?: MediaTarget; send?: boolean };

  const validateSource = (params: MediaParams) => {
    const sources = [params.url, params.data, params.filePath, params.fileId].filter(value => value !== undefined);
    const count = sources.length;

    return count === 1 && sources.every(value => typeof value === 'string' && value.length > 0);
  };

  /**
   * 上传媒体文件（默认不发送，send=true 使用平台主动发送）
   * @param params.type 媒体类型
   * @param params.url 文件 URL
   * @param params.data base64 数据
   * @param params.name 文件名
   */
  type ResourceParams = MediaSourceInput & { type: 'image'; usage: MediaUsage; target?: MediaTarget };
  /** Temporary resource. Keep the source for future events. A platform expiry is not a retention guarantee. */
  function upload(params: ResourceParams): Promise<Result<MediaResource>>;
  function upload(params: UploadParams): Promise<Result<MediaReceipt>>;
  async function upload(params: UploadParams | ResourceParams): Promise<Result<MediaReceipt | MediaResource>> {
    if ('usage' in params) {
      if (['send', 'fileId', 'replyId', 'eventId', 'referenceId', 'sequence', 'wakeup', 'content'].some(key => key in params)) {
        return createResult(ResultCode.FailParams, 'Resource uploads prepare an image; delivery parameters belong to message.send', null);
      }
      const { url, filePath, data, name } = params;
      const source = {
        ...(url !== undefined && { url }),
        ...(filePath !== undefined && { filePath }),
        ...(data !== undefined && { data }),
        name
      } as MediaSourceInput;

      try {
        validateMediaSource(source);
      } catch (error) {
        return createResult(ResultCode.FailParams, error.message, null);
      }

      return call('media.resource.upload', { type: params.type, usage: params.usage, source, target: params.target });
    }
    if (['replyId', 'eventId', 'referenceId', 'sequence', 'wakeup', 'content'].some(key => key in params)) {
      return createResult(ResultCode.FailParams, translate('result.use.media.send.for.message.delivery.options'), null);
    }
    if (!validateSource(params)) {
      return createResult(ResultCode.FailParams, translate('result.provide.exactly.one.media.source'), null);
    }
    try {
      const results = await sendAction({
        action: 'media.upload',
        payload: { event: valueEvent, BotId: valueEvent.BotId, target: params.target ?? resolveActionTarget(valueEvent), params }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || results[0] || createResult(ResultCode.Warn, translate('result.media.upload.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.upload.media'), null);
    }
  }

  /**
   * 发送媒体到频道
   * @param channelId 频道 ID（不传则使用事件上下文）
   */
  const sendChannel = async (params: MediaParams & { channelId?: string; BotId?: string }): Promise<Result> => {
    const cid = params.channelId || params.target?.targetId || valueEvent.ChannelId;
    const contextTarget = params.target ?? resolveActionTarget(valueEvent);
    const target = contextTarget && { ...contextTarget, targetId: cid, BotId: params.BotId ?? contextTarget.BotId ?? valueEvent.BotId };

    if (!validateSource(params) || (params.target && (params.target.targetId !== cid || !['group', 'channel'].includes(params.target.scope)))) {
      return createResult(ResultCode.FailParams, translate('result.invalid.media.source.or.conflicting.channel.target'), null);
    }

    if (!cid) {
      return createResult(ResultCode.FailParams, translate('result.missing.channelid'), null);
    }
    try {
      const results = await sendAction({
        action: 'media.send.channel',
        payload: { event: valueEvent, BotId: params.BotId ?? valueEvent.BotId, target, ChannelId: cid, params: { ...params, target } }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || results[0] || createResult(ResultCode.Warn, translate('result.media.send.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.send.media.to.channel'), null);
    }
  };

  /**
   * 发送媒体到用户
   * @param userId 用户 ID
   */
  const sendUser = async (params: MediaParams & { userId: string; BotId?: string }): Promise<Result> => {
    if (!validateSource(params) || (params.target && (params.target.targetId !== params.userId || !['c2c', 'direct'].includes(params.target.scope)))) {
      return createResult(ResultCode.FailParams, translate('result.invalid.media.source.or.conflicting.user.target'), null);
    }
    const target: ActionTarget = {
      scope: params.target?.scope ?? 'c2c',
      targetId: params.userId,
      BotId: params.BotId ?? params.target?.BotId ?? valueEvent.BotId
    };

    if (!params.userId) {
      return createResult(ResultCode.FailParams, translate('result.missing.userid'), null);
    }
    try {
      const results = await sendAction({
        action: 'media.send.user',
        payload: { event: valueEvent, BotId: params.BotId ?? valueEvent.BotId, target, UserId: params.userId, params: { ...params, target } }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || results[0] || createResult(ResultCode.Warn, translate('result.media.send.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.send.media.to.user'), null);
    }
  };

  /** Preferred scoped media API for group/C2C platforms. */
  const send = async (params: MediaParams): Promise<Result> => {
    const target = params.target ?? resolveActionTarget(valueEvent);

    if (!target?.targetId) {
      return createResult(ResultCode.FailParams, translate('result.missing.targetid'), null);
    }
    if (!validateSource(params)) {
      return createResult(ResultCode.FailParams, translate('result.provide.exactly.one.media.source'), null);
    }
    try {
      const results = await sendAction({
        action: 'media.send',
        payload: { event: valueEvent, BotId: valueEvent.BotId, target: { ...target, BotId: target.BotId ?? valueEvent.BotId }, params: { ...params, target } }
      });
      const result = results.find(item => item.code === ResultCode.Ok);

      return result || results[0] || createResult(ResultCode.Warn, translate('result.media.send.not.supported.or.failed'), null);
    } catch {
      return createResult(ResultCode.Fail, translate('result.failed.to.send.media'), null);
    }
  };

  const capabilities = async () => {
    const result = await call('media.resource.capabilities', {});
    const data = effectiveCapabilities(valueEvent, resolveActionTarget(valueEvent), result.code === ResultCode.Ok ? result.data : undefined);

    if (!data) { return result; }

    return result.code === ResultCode.Ok ? { ...result, data } : createResult(ResultCode.Ok, 'media.resource.capabilities', data);
  };
  const media = {
    create: Media.image,
    list: (params: MessagingActionMap['media.resource.list'][0]) => call('media.resource.list', params),
    delete: (resource: MediaResource): Promise<Result<unknown> & { media?: { reason?: MediaErrorCode } }> => call('media.resource.delete', { resource }),
    capabilities,
    /** Process-local aggregate. Does not fetch the remote inventory. */
    async gcStats() {
      const result = await call('media.resource.stats', { usage: 'markdown' });

      return {
        ...result,
        data:
          result.code === ResultCode.Ok && result.data
            ? { ...result.data, delivery: deliveryStats({ ...valueEvent, BotId: valueEvent.Target?.BotId ?? valueEvent.BotId }) }
            : null
      };
    },
    /** Declared policy, without uploading or listing any resources. */
    async gcPolicy({ usage }: { usage: MediaUsage }) {
      const result = await capabilities();

      return mediaGCPolicy(result.code === ResultCode.Ok ? result.data?.usages?.[usage] : undefined);
    },
    /** Fetch one page for its authoritative total. Missing limits never imply unlimited capacity. */
    async quota({ usage, snapshot }: { usage: MediaUsage; snapshot?: MediaCapabilities }): Promise<Result<MediaQuota>> {
      // A caller preparing a message may already have read capabilities for this account.
      if (snapshot) { return queryMediaQuota(call, snapshot, usage); }
      const capabilities = await call('media.resource.capabilities', {});

      if (capabilities.code !== ResultCode.Ok) { return { ...capabilities, data: null }; }

      return queryMediaQuota(call, capabilities.data, usage);
    },
    prepare: (params: MessagingActionMap['media.prepare'][0]) => call('media.prepare', params),
    finishPart: (params: MessagingActionMap['media.part.finish'][0]) => call('media.part.finish', params),
    complete: (params: MessagingActionMap['media.complete'][0]) => call('media.complete', params),
    upload,
    sendChannel,
    sendUser,
    send
  };

  return [media] as const;
};

export async function queryMediaQuota(
  call: ReturnType<typeof createActionCaller>,
  capabilities: MediaCapabilities,
  usage: MediaUsage
): Promise<Result<MediaQuota>> {
  const spec = capabilities?.usages?.[usage];

  if (!spec?.list) { return createResult(ResultCode.Warn, 'Platform cannot query this resource quota', null); }
  const result = await call('media.resource.list', { usage });

  if (result.code !== ResultCode.Ok) { return { ...result, data: null }; }
  const count = (n?: number) => (Number.isSafeInteger(n) && n >= 0 ? n : undefined);
  const used = count(result.data?.Total);
  const limit = count(spec.maxItems);
  const remaining = used !== undefined && limit !== undefined ? Math.max(0, limit - used) : undefined;

  return { code: ResultCode.Ok, message: 'media.quota', data: { limit, used, remaining, scope: spec.scope, checkedAt: Date.now() } };
}

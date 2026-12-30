import { effectiveCapabilities, learnKeyboardLimit } from './media-matrix.js';
import { needsPlan, planMedia, recoverImage } from './media-plan.js';
import type { DeliveryStrategy, MediaErrorCode, MessageInspection, MediaCapabilities } from '../types/media-resource.js';
import { cloneDeep } from 'lodash-es';
import type { MediaImage, MediaImageSource, MediaResource, MediaSourceInput } from '../types/media-resource.js';
import type { ActionContext, ActionTarget, DataEnums } from '../types/index.js';
import { createActionCaller } from './hooks/action-context.js';
import { ResultCode } from '../common/variable.js';

export const validateMediaSource = (source: MediaSourceInput) => {
  const values = [source?.url, source?.filePath, source?.data].filter(value => value !== undefined);

  if (values.length !== 1 || values.some(value => typeof value !== 'string' || !value)) {
    throw new Error('Provide exactly one media source: url, filePath or data');
  }
  if (source.url && !['http:', 'https:'].includes(new URL(source.url).protocol)) {
    throw new Error('Media source URL must use HTTP or HTTPS');
  }
  if (source.name !== undefined && (typeof source.name !== 'string' || !source.name)) {
    throw new Error('Media source name must be a non-empty string');
  }
};
/** Pure construction: no IO, credentials, upload or target binding. */
export const Media = {
  image(source: MediaSourceInput): MediaImageSource {
    validateMediaSource(source);

    return { kind: 'media-source', type: 'image', source: { ...source } };
  }
};

class InvalidResource extends Error {
  constructor(message: string, readonly reason: MediaErrorCode = 'MEDIA_SCOPE_MISMATCH') {
    super(message);
  }
}

export const assertMediaOwner = (image: MediaImage, context: ActionContext, target?: ActionTarget) => {
  if (image.type !== 'image' || !['media-source', 'media-resource'].includes(image.kind)) {
    throw new Error('Expected an image source or resource');
  }
  if (image.kind === 'media-source') {
    validateMediaSource(image.source);

    return;
  }
  const botId = target?.BotId ?? context.BotId;

  if (
    typeof image.id !== 'string' ||
    !image.id ||
    typeof image.reference !== 'string' ||
    !image.reference ||
    typeof image.owner?.platform !== 'string' ||
    !image.owner.platform ||
    typeof image.owner.botId !== 'string' ||
    !image.owner.botId
  ) {
    throw new Error('Invalid media resource');
  }
  if ((context.Platform && image.owner.platform !== context.Platform) || (botId && image.owner.botId !== botId)) {
    throw new InvalidResource('Media resource belongs to a different platform or bot');
  }
  if (image.usage !== 'message' && image.usage !== 'markdown') {
    throw new InvalidResource('Unknown resource usage', 'MEDIA_USAGE_UNSUPPORTED');
  }
  if (image.expiration?.mode === 'fixed' && image.expiration.expiresAt !== undefined && image.expiration.expiresAt <= Date.now()) {
    throw new InvalidResource('Image resource has expired', 'MEDIA_EXPIRED');
  }
  if (
    image.target &&
    ((image.target.BotId && image.target.BotId !== image.owner.botId) || image.target.scope !== target?.scope || image.target.targetId !== target.targetId)
  ) {
    throw new InvalidResource('Media resource belongs to a different conversation');
  }
};

export class MediaPreparationError extends Error {
  constructor(message: string, readonly resources: MediaResource[], readonly failure?: unknown, readonly reason: MediaErrorCode = 'MESSAGE_CONVERSION_FAILED') {
    super(message);
  }
}

export const hasStructuredMedia = (items: any[]): boolean =>
  items.some(
    item => Boolean(item.media) || ((item.type === 'Markdown' || item.type === 'MD.blockquote') && Array.isArray(item.value) && hasStructuredMedia(item.value))
  );

// Legacy URL and Buffer nodes can also form unsupported combinations.
export const needsMediaPreparation = (items: DataEnums[], platform?: string) => hasStructuredMedia(items) || needsPlan(items, platform);

function validateImages(snapshot: DataEnums[], context: ActionContext, target?: ActionTarget) {
  // Validate every ownership boundary before initiating any remote upload.
  const validate = (items: any[]) => {
    for (const item of items) {
      if (item.media) {
        if (item.type !== 'Image' && item.type !== 'MD.image') {
          throw new Error('Media sources must be placed in image nodes');
        }
        assertMediaOwner(item.media, context, target);
      }
      if ((item.type === 'Markdown' || item.type === 'MD.blockquote') && Array.isArray(item.value)) {
        validate(item.value);
      }
    }
  };
  validate(snapshot);
}

async function capabilities(call: ReturnType<typeof createActionCaller>) {
  const result = await call('media.resource.capabilities', {});
  return result.code === ResultCode.Ok ? result.data : undefined;
}

/** Read-only: never resolve, fetch or upload a source. */
export async function inspectMessageMedia(
  format: DataEnums[],
  context: ActionContext,
  target?: ActionTarget,
  strategy: DeliveryStrategy = 'auto'
): Promise<MessageInspection> {
  const snapshot = cloneDeep(format);
  try {
    if (!snapshot?.length) throw new InvalidResource('Empty message', 'MESSAGE_CONVERSION_FAILED');
    validateImages(snapshot, context, target);
  } catch (error) {
    const requested = snapshot?.some(item => item.type === 'Markdown' || item.type === 'MarkdownOriginal') ? 'markdown' : 'message';
    return {
      strategy,
      supported: false,
      plan: { requested, actual: requested, converted: false, degraded: false },
      estimated: { uploads: 0 },
      warnings: [{ code: error instanceof InvalidResource ? error.reason : 'MESSAGE_CONVERSION_FAILED', message: error.message }]
    };
  }
  const call = createActionCaller({ ...context, Target: target, BotId: target?.BotId ?? context.BotId });
  return planMedia(snapshot, strategy, effectiveCapabilities(context, target, await capabilities(call))).inspection;
}

export const prepareMessageMedia = async (format: DataEnums[], context: ActionContext, target?: ActionTarget, strategy?: DeliveryStrategy) => {
  const snapshot = cloneDeep(format);
  const resources: MediaResource[] = [];
  const call = createActionCaller({ ...context, Target: target, BotId: target?.BotId ?? context.BotId });
  let caps: MediaCapabilities | undefined;
  let reused = false;
  let uploaded = false;
  const walk = async (items: any[]): Promise<any[]> => {
    const output = [];

    for (const item of items) {
      if ((item.type === 'Markdown' || item.type === 'MD.blockquote') && Array.isArray(item.value)) {
        output.push({ ...item, value: await walk(item.value) });
      } else if ((item.type === 'Image' || item.type === 'MD.image') && item.media) {
        const image = item.media as MediaImage;
        const usage = item.type === 'MD.image' ? 'markdown' : 'message';

        if (image.kind === 'media-source' && usage === 'message') {
          const source = image.source;
          const value = source.url ?? (source.filePath ? `file://${source.filePath}` : `base64://${source.data.replace(/^base64:\/\//, '')}`);

          output.push({ ...item, value, media: undefined });
          continue;
        }
        if (image.kind === 'media-resource' && image.usage !== usage) {
          throw new Error('Media resource was prepared for a different usage; reuse the original source instead');
        }
        const result = await call('media.resource.resolve', { image, usage, target });

        if (result.code !== ResultCode.Ok) {
          const reason = (result as { media?: { reason?: MediaErrorCode } }).media?.reason;
          throw new MediaPreparationError('This platform could not prepare the image for its placement', resources, result, reason);
        }
        const resource = result.data;

        assertMediaOwner(resource, context, target);
        if (resource.usage !== usage) {
          throw new Error('Adapter returned a resource for a different usage');
        }
        if (image.kind === 'media-resource' || (result as { reused?: boolean }).reused) reused = true;
        else uploaded = true;
        resources.push(resource);
        output.push({ ...item, value: resource.reference, media: usage === 'message' ? resource : undefined });
      } else {
        output.push(item);
      }
    }

    return output;
  };

  try {
    validateImages(snapshot, context, target);
    if (strategy !== undefined || needsPlan(snapshot, context.Platform)) caps = effectiveCapabilities(context, target, await capabilities(call));
    let decision = planMedia(snapshot, strategy ?? 'auto', caps);
    if (decision.error) throw new MediaPreparationError(decision.error.message, resources, undefined, decision.error.code);
    let prepared: DataEnums[];
    let controls: DataEnums[] | undefined;
    try {
      prepared = await walk(decision.format);
    } catch (error) {
      // Only known preparation failures are safe to retry. No message has been sent yet.
      if (
        !(error instanceof MediaPreparationError) ||
        (strategy !== 'fallback' && (strategy === 'strict' || context.Platform !== 'qq-bot' || error.reason !== 'MEDIA_QUOTA_EXCEEDED')) ||
        decision.inspection.plan.degraded ||
        !['MEDIA_QUOTA_EXCEEDED', 'MEDIA_TOO_LARGE', 'MEDIA_USAGE_UNSUPPORTED'].includes(error.reason)
      )
        throw error;
      const recovery = recoverImage(snapshot, caps, error.reason, context.Platform === 'qq-bot');
      decision = recovery.decision;
      controls = recovery.controls;
      if (decision.error || !decision.inspection.plan.degraded) throw error;
      prepared = await walk(decision.format);
    }
    const delivery = decision.inspection.plan;
    if (resources.length) Object.assign(delivery, { reused, uploaded });
    return { format: prepared, resources, delivery, controls };
  } catch (error) {
    if (error instanceof MediaPreparationError) {
      throw error;
    }
    throw new MediaPreparationError(
      error instanceof Error ? error.message : 'Media preparation failed',
      resources,
      error,
      error instanceof InvalidResource ? error.reason : undefined
    );
  }
};

/** A retry requires a single definitive rejection AND a different, valid delivery plan.
 * Never retry a degraded delivery, ambiguous transport failure, or an already converted message.
 */
export async function keyboardRecovery(
  results: readonly { code: number; data?: unknown; media?: { stage?: string; reason?: string; rejectedBeforeDelivery?: boolean } }[],
  prepared: { format: DataEnums[]; delivery?: MessageInspection['plan'] },
  context: ActionContext,
  target?: ActionTarget,
  strategy?: DeliveryStrategy
) {
  const failure = results[0]?.media;
  const receipt = results[0]?.data;
  if (receipt && typeof receipt === 'object' && ('id' in receipt || 'message_id' in receipt || 'messageId' in receipt || 'MessageId' in receipt)) return;
  if (
    results.length !== 1 ||
    results[0].code !== ResultCode.Fail ||
    failure?.stage !== 'send' ||
    failure.reason !== 'MESSAGE_COMBINATION_UNSUPPORTED' ||
    failure.rejectedBeforeDelivery !== true ||
    !prepared.delivery ||
    prepared.delivery.degraded ||
    !prepared.format.some(i => i.type === 'BT.group' || i.type === 'ButtonGroup')
  )
    return;
  const learned = learnKeyboardLimit(prepared.format, context, target);
  if (prepared.delivery.actual !== 'message' || strategy === 'strict' || (learned && learned !== 'image' && learned !== 'text')) return;
  const replacement = await prepareMessageMedia(prepared.format, context, target, 'auto');
  if (replacement.controls || (replacement.delivery.actual === 'markdown' && replacement.delivery.converted && !replacement.delivery.degraded))
    return replacement;
}

export async function sendDeferredControls(
  controls: DataEnums[] | undefined,
  results: readonly { code: number }[],
  submit: (items: DataEnums[]) => Promise<unknown>
) {
  if (!controls?.length || results.length !== 1 || results[0].code !== ResultCode.Ok) return;
  // Never turn a successful image receipt into a failed send or replay its caption.
  await submit([{ type: 'Markdown', value: [{ type: 'MD.content', value: '快捷操作' }] }, ...controls]).catch(() => {});
}

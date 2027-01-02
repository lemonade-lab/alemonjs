import { runMediaSend, type MediaEvent } from '../common/media-event.js';
import { mediaStorage, temporaryImages } from './media-storage.js';
import { effectiveCapabilities, learnKeyboardLimit } from './media-matrix.js';
import { needsPlan, planMedia, recoverImage } from './media-plan.js';
import type { DeliveryStrategy, MediaErrorCode, MessageInspection, MediaCapabilities } from '../types/media-resource.js';
import { cloneDeep } from 'lodash-es';
import type { MediaImage, MediaImageSource, MediaResource, MediaSourceInput } from '../types/media-resource.js';
import type { ActionContext, ActionTarget, DataEnums } from '../types/index.js';
import { createActionCaller } from './hooks/action-context.js';
import { logger } from '../common/logger.js';
import { createResult, type Result } from '../common/result.js';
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
    typeof image.id !== 'string'
    || !image.id
    || typeof image.reference !== 'string'
    || !image.reference
    || typeof image.owner?.platform !== 'string'
    || !image.owner.platform
    || typeof image.owner.botId !== 'string'
    || !image.owner.botId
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
    image.target
    && ((image.target.BotId && image.target.BotId !== image.owner.botId) || image.target.scope !== target?.scope || image.target.targetId !== target.targetId)
  ) {
    throw new InvalidResource('Media resource belongs to a different conversation');
  }
};

export class MediaPreparationError extends Error {
  constructor(message: string, readonly resources: MediaResource[], readonly failure?: unknown, readonly reason: MediaErrorCode = 'MESSAGE_CONVERSION_FAILED') {
    super(message);
  }
}

export const hasStructuredMedia = (items: any[]): boolean => items.some(
    item => Boolean(item.media) || ((item.type === 'Markdown' || item.type === 'MD.blockquote') && Array.isArray(item.value) && hasStructuredMedia(item.value))
  );

// Legacy URL and Buffer nodes can also form unsupported combinations.
export const needsMediaPreparation = (items: DataEnums[], platform?: string) => hasStructuredMedia(items)
  || needsPlan(items, platform)
  || (platform === 'qq-bot' && items.some(item => item.type === 'Markdown' && hasImageNode(item.value)));

function hasImageNode(items: ReadonlyArray<{ type: string; value?: unknown }>): boolean {
  return items.some(item => item.type === 'MD.image' || (item.type === 'MD.blockquote' && Array.isArray(item.value) && hasImageNode(item.value)));
}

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
    if (!snapshot?.length) { throw new InvalidResource('Empty message', 'MESSAGE_CONVERSION_FAILED'); }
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

  return planMedia(snapshot, strategy, effectiveCapabilities(context, target, await capabilities(call)), undefined, temporaryImages(mediaStorage())?.stage)
    .inspection;
}

export const prepareMessageMedia = async (
  format: DataEnums[],
  context: ActionContext,
  target?: ActionTarget,
  strategy?: DeliveryStrategy,
  sendScope?: MediaEvent
) => {
  const snapshot = cloneDeep(format);
  const resources: MediaResource[] = [];
  const call = createActionCaller({ ...context, Target: target, BotId: target?.BotId ?? context.BotId }, sendScope);
  let caps: MediaCapabilities | undefined;
  const storage = temporaryImages(mediaStorage());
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
          const md = caps?.usages?.markdown;

          if (
            storage
            && usage === 'markdown'
            && image.kind === 'media-source'
            && !image.source.url
            && md?.externalUrl
            && md.available !== false
            && (reason === 'MEDIA_QUOTA_EXCEEDED' || reason === 'MEDIA_TOO_LARGE' || reason === 'MEDIA_USAGE_UNSUPPORTED')
          ) {
            const value = await storage.upload(image.source);

            if (value) {
              output.push({ ...item, value, media: undefined });
              uploaded = true;
              continue;
            }
          }
          throw new MediaPreparationError('This platform could not prepare the image for its placement', resources, result, reason);
        }
        const resource = result.data;

        assertMediaOwner(resource, context, target);
        if (resource.usage !== usage) {
          throw new Error('Adapter returned a resource for a different usage');
        }
        if (image.kind === 'media-resource' || (result as { reused?: boolean }).reused) { reused = true; } else { uploaded = true; }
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
    if (
      strategy !== undefined
      || needsPlan(snapshot, context.Platform)
      || (storage && snapshot.some(item => item.type === 'Markdown') && hasStructuredMedia(snapshot))
    ) {
      caps = effectiveCapabilities(context, target, await capabilities(call));
    }
    let decision = planMedia(storage ? cloneDeep(snapshot) : snapshot, strategy ?? 'auto', caps, undefined, storage?.stage);

    if (storage?.pending) {
      const resolveUrl = decision.error ? undefined : await storage.commit();

      // Rebuild from the untouched input so transformed Markdown and plain
      // text also receive the winning concurrent uploader's actual URL.
      decision = planMedia(cloneDeep(snapshot), strategy ?? 'auto', caps, undefined, resolveUrl);
      uploaded = !!resolveUrl;
    }
    if (decision.error) { throw new MediaPreparationError(decision.error.message, resources, undefined, decision.error.code); }
    let prepared: DataEnums[];
    let controls: DataEnums[] | undefined;

    try {
      prepared = await walk(decision.format);
    } catch (error) {
      // Only known preparation failures are safe to retry. No message has been sent yet.
      if (
        !(error instanceof MediaPreparationError)
        || (strategy !== 'fallback' && (strategy === 'strict' || context.Platform !== 'qq-bot' || error.reason !== 'MEDIA_QUOTA_EXCEEDED'))
        || decision.inspection.plan.degraded
        || !['MEDIA_QUOTA_EXCEEDED', 'MEDIA_TOO_LARGE', 'MEDIA_USAGE_UNSUPPORTED'].includes(error.reason)
      ) { throw error; }
      const recovery = recoverImage(snapshot, caps, error.reason, context.Platform === 'qq-bot');

      decision = recovery.decision;
      controls = recovery.controls;
      if (decision.error || !decision.inspection.plan.degraded) { throw error; }
      prepared = await walk(decision.format);
    }
    const delivery = decision.inspection.plan;

    if (resources.length || uploaded) {
      Object.assign(delivery, { reused, uploaded });
    }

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

// An ambiguous transport outcome is a failed receipt, never an invitation
// to resubmit. S3-backed messages have no platform resource handles.
export async function submitMedia(
  prepared: { format: DataEnums[]; resources: MediaResource[]; delivery?: MessageInspection['plan'] },
  submit: (format: DataEnums[]) => Promise<Result[]>
): Promise<Result[]> {
  if (!prepared.resources.length && !prepared.delivery?.uploaded) {
    return submit(prepared.format);
  }
  const failed = (message: string, failure?: unknown) => ({
    ...createResult(ResultCode.Fail, message, null),
    media: { stage: 'send', resources: prepared.resources, ...(failure !== undefined && { failure }) }
  });

  try {
    const receipts = await submit(prepared.format);

    return receipts?.length ? receipts : [failed('Adapter did not return a message receipt')];
  } catch (error) {
    return [failed('Media was prepared but message sending failed', error)];
  }
}

/** A retry requires a single definitive rejection AND a different, valid delivery plan.
 * Never retry a degraded delivery, ambiguous transport failure, or an already converted message.
 */
export async function keyboardRecovery(
  results: readonly { code: number; data?: unknown; media?: { stage?: string; reason?: string; rejectedBeforeDelivery?: boolean } }[],
  prepared: { format: DataEnums[]; delivery?: MessageInspection['plan'] },
  context: ActionContext,
  target?: ActionTarget,
  strategy?: DeliveryStrategy,
  sendScope?: MediaEvent
) {
  const failure = results[0]?.media;
  const receipt = results[0]?.data;

  if (receipt && typeof receipt === 'object' && ('id' in receipt || 'message_id' in receipt || 'messageId' in receipt || 'MessageId' in receipt)) { return; }
  if (
    results.length !== 1
    || results[0].code !== ResultCode.Fail
    || failure?.stage !== 'send'
    || failure.reason !== 'MESSAGE_COMBINATION_UNSUPPORTED'
    || failure.rejectedBeforeDelivery !== true
    || !prepared.delivery
    || prepared.delivery.degraded
    || !prepared.format.some(i => i.type === 'BT.group' || i.type === 'ButtonGroup')
  ) { return; }
  const learned = learnKeyboardLimit(prepared.format, context, target);

  if (prepared.delivery.actual !== 'message' || strategy === 'strict' || (learned && learned !== 'image' && learned !== 'text')) { return; }
  const replacement = await prepareMessageMedia(prepared.format, context, target, 'auto', sendScope);

  if (replacement.controls || (replacement.delivery.actual === 'markdown' && replacement.delivery.converted && !replacement.delivery.degraded)) { return replacement; }
}

// The application sees the final plan even when the adapter runs remotely.
// Keep one aggregate per active account, never the message or its recipients.
const newDelivery = () => ({
  attempts: 0,
  delivered: 0,
  degraded: 0,
  failed: 0,
  imageTransferFailed: 0,
  imageTransferRecovered: 0,
  expiredResourceRecovered: 0
});
const deliveries = new Map<string, ReturnType<typeof newDelivery>>();

function deliveryKey(context: ActionContext) {
  return JSON.stringify([context.Platform, context.BotId]);
}
export function deliveryStats(context: ActionContext) {
  const counts = deliveries.get(deliveryKey(context)) ?? newDelivery();

  return { ...counts, degradedRate: counts.delivered ? counts.degraded / counts.delivered : 0 };
}

function containsReference(items: ReadonlyArray<{ type: string; value?: unknown; media?: MediaImage }>): boolean {
  return items.some(
    i => i.media?.kind === 'media-resource'
      || i.type === 'MarkdownOriginal'
      || (typeof i.value === 'string' && i.value.includes('qqbot-media://'))
      || (['Markdown', 'MD.blockquote'].includes(i.type) && Array.isArray(i.value) && containsReference(i.value))
  );
}

export function deliverMedia(
  items: DataEnums[],
  context: ActionContext,
  target: ActionTarget | undefined,
  strategy: DeliveryStrategy | undefined,
  submit: (format: DataEnums[]) => Promise<Result[]>
) {
  return runMediaSend(async scope => {
    const key = deliveryKey({ ...context, BotId: target?.BotId ?? context.BotId });
    const counts = deliveries.get(key) ?? newDelivery();

    if (!deliveries.has(key) && deliveries.size >= 256) { deliveries.delete(deliveries.keys().next().value); }
    deliveries.set(key, counts);
    counts.attempts++;
    try {
      // Keep the original input, never retry a prepared temporary reference.
      const original = context.Platform === 'qq-bot' ? cloneDeep(items) : items;
      let prepared = await prepareMessageMedia(original, context, target, strategy, scope);
      let result = await submitMedia(prepared, submit);
      const failure = (result[0] as { media?: { stage?: string; reason?: string; rejectedBeforeDelivery?: boolean } })?.media;
      const transfer = failure?.reason === 'MEDIA_TRANSFER_FAILED';

      if (transfer) { counts.imageTransferFailed++; }
      const recoverImageSend
        = context.Platform === 'qq-bot'
        && result.length === 1
        && result[0].code === ResultCode.Fail
        && failure?.stage === 'send'
        && failure.rejectedBeforeDelivery === true
        && (transfer || failure.reason === 'MEDIA_EXPIRED')
        && !result[0].data
        && prepared.format.some(i => i.type === 'Markdown' && hasImageNode(i.value))
        && !prepared.delivery?.degraded
        && !containsReference(original);
      const retry = recoverImageSend
        ? await prepareMessageMedia(original, context, target, strategy, scope)
        : await keyboardRecovery(result, prepared, context, target, strategy, scope);

      if (retry) {
        prepared = retry;
        result = await submitMedia(retry, submit);
      }
      if (result?.some(r => r.code === ResultCode.Ok)) {
        counts.delivered++;
        if (recoverImageSend) {
          if (transfer) { counts.imageTransferRecovered++; } else { counts.expiredResourceRecovered++; }
        }
        if (prepared.delivery?.degraded) { counts.degraded++; }
      } else { counts.failed++; }

      return { prepared, result };
    } catch (error) {
      counts.failed++;
      throw error;
    }
  });
}

// Process-local counts for successfully delivered QQ image bodies with buttons.
// Count a split only once, regardless of the outcome of the second request.
const cards = { delivered: 0, split: 0, controlsFailed: 0 };

export async function sendDeferredControls(
  platform: string | undefined,
  original: DataEnums[],
  controls: DataEnums[] | undefined,
  results: readonly { code: number }[],
  submit: (items: DataEnums[]) => Promise<Result[]>
): Promise<Result[]> {
  if (results.length !== 1 || results[0].code !== ResultCode.Ok) { return []; }
  const card = platform === 'qq-bot' && original.some(i => i.type === 'Image') && original.some(i => i.type === 'BT.group' || i.type === 'ButtonGroup');

  if (card) { cards.delivered++; }
  if (!controls?.length) { return []; }
  if (card) { cards.split++; }
  // Keep the image receipt first. Never replay it even when the second request fails.
  let receipts: Result[] = [];

  try {
    receipts = await submit([{ type: 'Markdown', value: [{ type: 'MD.content', value: '快捷操作' }] }, ...controls]);
  } catch {
    // Ambiguous transport failure. Only report it, never retry.
  }
  if (!receipts?.length) { receipts = [{ code: ResultCode.Fail, message: 'No receipt for deferred controls', data: null }]; }
  if (card) {
    if (receipts.some(r => r.code !== ResultCode.Ok)) { cards.controlsFailed++; }
    logger.info('[qq-bot][MediaDelivery]', { ...cards, splitRate: cards.split / cards.delivered });
  }

  return receipts;
}

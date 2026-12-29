import { portableFormat } from './format/markdown-render.js';
import type { DataEnums, DataMarkDown, DataButtonGroup } from '../types/index.js';
import type { MediaCapability, DeliveryStrategy, MediaCapabilities, MediaErrorCode, MessageInspection } from '../types/media-resource.js';

type Part = DataMarkDown['value'][number];
const hasMarkdown = (items: DataEnums[]) => items.some(i => i.type === 'Markdown' || i.type === 'MarkdownOriginal');
const attachment = (i: DataEnums) => ['Image', 'ImageFile', 'ImageURL', 'Audio', 'Video', 'Attachment'].includes(i.type);
function* images(parts: Part[]): Generator<Extract<Part, { type: 'MD.image' }>> {
  for (const part of parts) {
    if (part.type === 'MD.image') yield part;
    if (part.type === 'MD.blockquote' && Array.isArray(part.value)) yield* images(part.value);
  }
}

// The browser knows the number of local images but cannot know the adapter cache.
export function estimateMaterials(uploads: number, capability?: MediaCapability): MessageInspection['estimated'] {
  return capability?.maxItems === undefined ? { uploads } : { uploads, quotaCost: uploads };
}

const isGroup = (i: DataEnums): i is DataButtonGroup => i.type === 'BT.group' || i.type === 'ButtonGroup';
const isImage = (i: DataEnums) => i.type === 'Image' || i.type === 'ImageFile' || i.type === 'ImageURL';
const attachmentKind = (i: DataEnums) => (i.type === 'Audio' ? 'audio' : i.type === 'Video' ? 'video' : isImage(i) ? 'image' : 'attachment');

function inlineImage(item: DataEnums): DataMarkDown | undefined {
  if (item.type !== 'Image' && item.type !== 'ImageFile' && item.type !== 'ImageURL') return;
  let media = item.type === 'Image' ? item.media : undefined;
  if (media?.kind === 'media-resource' && media.usage !== 'markdown') return;
  if (!media) {
    const value = item.value;
    if (!value) return;
    if (item.type === 'ImageFile' || value.startsWith('file://'))
      media = { kind: 'media-source', type: 'image', source: { filePath: value.replace(/^file:\/\//, '') } };
    else if (/^https?:\/\//i.test(value)) media = { kind: 'media-source', type: 'image', source: { url: value } };
    else if (/^(?:(?:base64|buffer):\/\/)?[A-Za-z0-9+/]+=*$/.test(value))
      media = { kind: 'media-source', type: 'image', source: { data: value.replace(/^(base64|buffer):\/\//, '') } };
    else return;
  }
  return { type: 'Markdown', value: [{ type: 'MD.image', value: '', media }] };
}

// Keep legacy, directly usable messages off the capability RPC path.
export function needsPlan(items: DataEnums[], platform?: string) {
  const attachments = items.filter(attachment).length;
  // OneBot already accepts consecutive native segments, including multiple images.
  if (
    platform !== 'onebot' &&
    (attachments > 1 || (attachments && hasMarkdown(items)) || items.some(i => isGroup(i) || i.type === 'Embed' || i.type === 'Select'))
  )
    return true;
  return items.some(item => {
    if (item.type === 'Image' && item.media?.kind === 'media-resource' && item.media.usage !== 'message') return true;
    if (item.type !== 'Markdown') return false;
    for (const { media } of images(item.value)) {
      if (media?.kind === 'media-resource' ? media.usage !== 'markdown' : media?.source.url) return true;
      if (attachments || (media && platform !== 'qq-bot')) return true;
    }
    return false;
  });
}

// Only flatten a single source-backed image and its caption. Never split a
// delivery, discard interactive elements, or reinterpret a platform token as a URL.
function captionedImage(items: DataEnums[], keepButtons: boolean) {
  const result: DataEnums[] = [];
  let count = 0;
  for (const item of items) {
    if (item.type === 'Text' || (keepButtons && isGroup(item))) {
      result.push(item);
      continue;
    }
    if (item.type !== 'Markdown') return;
    for (const part of item.value) {
      if (part.type === 'MD.image') {
        if (++count > 1 || (part.media?.kind === 'media-resource' ? part.media.usage !== 'message' : !part.media && !/^https?:\/\//i.test(part.value))) return;
        result.push({ type: 'Image', value: part.value, media: part.media });
      } else if (part.type === 'MD.newline') result.push({ type: 'Text', value: '\n' });
      else if (part.type === 'MD.text' || part.type === 'MD.content' || part.type === 'MD.bold' || part.type === 'MD.italic')
        result.push({ type: 'Text', value: part.value });
      else return;
    }
  }
  return count === 1 ? result : undefined;
}

export function planMedia(
  items: DataEnums[],
  strategy: DeliveryStrategy,
  caps?: MediaCapabilities,
  failure?: MediaErrorCode
): { format: DataEnums[]; inspection: MessageInspection; error?: { code: MediaErrorCode; message: string } } {
  const requested = hasMarkdown(items) ? 'markdown' : 'message';
  const md = caps?.usages?.markdown;
  const native = caps?.usages?.message;
  const inspection: MessageInspection = {
    strategy,
    supported: null,
    plan: { requested, actual: requested, converted: false, degraded: false },
    warnings: [],
    estimated: { uploads: 0 }
  };
  const { plan, warnings, estimated } = inspection;
  const reject = (code: MediaErrorCode, message: string) => {
    inspection.supported = false;
    warnings.push({ code, message });
    return { format: items, inspection, error: { code, message } };
  };
  if (!['auto', 'strict', 'fallback'].includes(strategy)) return reject('MESSAGE_CONVERSION_FAILED', 'Unknown delivery strategy');
  const rules = caps?.combinations;
  if (rules?.portable) {
    try {
      const result = portableFormat(items, rules.portable.native, rules.portable.markdownImageUrl);
      if (strategy === 'strict' && result.converted) return reject('MESSAGE_COMBINATION_UNSUPPORTED', '当前平台需要转换消息');
      inspection.supported = true;
      plan.actual = result.usesMarkdown ? 'markdown' : 'message';
      plan.converted = plan.degraded = result.converted;
      if (result.converted) warnings.push({ code: 'MEDIA_DEGRADED', message: 'Markdown、交互组件或非原生附件将转换为普通消息' });
      return { format: result.format, inspection };
    } catch (error) {
      return reject('MESSAGE_COMBINATION_UNSUPPORTED', error instanceof Error ? error.message : '消息无法转换');
    }
  }
  const groups = items.filter(isGroup);
  const keys = rules?.buttonGroup;
  const rows = groups.flatMap(g => g.value);
  const conflict = (reason: string) => reject('MESSAGE_COMBINATION_UNSUPPORTED', reason);
  if (keys?.maxRows !== undefined && rows.length > keys.maxRows) return conflict('按钮组合计最多支持 ' + keys.maxRows + ' 行');
  if (keys?.maxColumns !== undefined && rows.some(row => row.value.length > keys.maxColumns!)) return conflict('每行最多支持 ' + keys.maxColumns + ' 个按钮');
  const buttons = groups.length > 0 && !keys?.asText;
  const files = items.filter(attachment);
  const material = (i: DataEnums) => i.type === 'Image' && i.media?.kind === 'media-resource' && i.media.usage === 'markdown';
  const standalone = files.filter(i => !material(i));
  const hasMaterial = files.some(material);
  const plainMarkdown = requested === 'markdown' && md?.available === false && keys?.asText;
  const markdown = (requested === 'markdown' && !plainMarkdown) || hasMaterial;
  const inlineBefore = items.some(i => i.type === 'Markdown' && !images(i.value).next().done);
  if (native?.maxAttachments !== undefined && standalone.length > native.maxAttachments)
    return conflict('每条消息最多支持 ' + native.maxAttachments + ' 个独立附件，请分开发送');
  if (md?.mixedAttachments === false && standalone.length && (inlineBefore || hasMaterial)) return conflict('Markdown 图片与独立附件无法在同一条消息中发送');
  const needsImage = standalone.some(i => isImage(i) && ((buttons && rules?.image?.buttonGroup === false) || (markdown && rules?.image?.markdown === false)));
  const needsText = buttons && !markdown && !files.length && items.some(i => !isGroup(i)) && rules?.text?.buttonGroup === false;
  const promote = hasMaterial || needsImage || needsText;
  if (hasMaterial && (strategy === 'strict' || !md?.compatibleWith?.includes('message') || md.available === false))
    return reject('MEDIA_USAGE_UNSUPPORTED', 'Media resource was prepared for a different usage; Markdown conversion is unavailable');
  if ((needsImage || needsText) && (strategy === 'strict' || md?.available !== true || (needsImage && !md.compatibleWith?.includes('message'))))
    return conflict('该组合需要转换为 Markdown，请检查发送策略与目标能力');
  if (buttons && (markdown || promote) && (rules?.markdown?.buttonGroup === false || (promote && rules?.markdown?.buttonGroup !== true && !hasMaterial)))
    return conflict('当前目标不支持 Markdown 与按钮组组合');
  for (const file of standalone) {
    if (needsImage && isImage(file)) continue;
    const rule = rules?.[attachmentKind(file)];
    if (buttons && rule?.buttonGroup === false) return conflict('该附件无法与按钮组一起发送，请分开发送');
    if ((markdown || promote) && rule?.markdown === false) return conflict('该附件无法保留 Markdown 正文，请分开发送');
  }
  const readable =
    plainMarkdown ||
    (groups.length && keys?.asText) ||
    items.some(i => (i.type === 'Select' && rules?.select?.asText) || (i.type === 'Embed' && rules?.embed?.asText));
  if (readable) {
    if (strategy === 'strict') return conflict('当前目标只能将部分组件转为文字');
    plan.degraded = true;
    if (plainMarkdown) {
      plan.actual = 'message';
      plan.converted = true;
    }
    warnings.push({ code: 'MEDIA_DEGRADED', message: 'Markdown 或部分组件将以文字展示' });
  }
  const format: DataEnums[] = [];
  for (const item of items) {
    if (material(item) || (needsImage && isImage(item))) {
      const image = inlineImage(item);
      if (!image) return conflict('需要图片原始地址、文件或 Markdown 素材，无法转换普通附件凭据');
      format.push(image);
    } else if (needsText && item.type === 'Text') format.push({ type: 'Markdown', value: [{ type: 'MD.content', value: item.value }] });
    else if (needsText && item.type === 'Link')
      format.push({ type: 'Markdown', value: [{ type: 'MD.link', value: { text: item.value, url: item.options?.link } }] });
    else if (needsText && item.type === 'Mention')
      format.push({
        type: 'Markdown',
        value: [
          {
            type: 'MD.mention',
            value: item.options?.belong === 'everyone' ? 'everyone' : item.value,
            options: { belong: item.options?.belong === 'channel' ? 'channel' : 'user' }
          }
        ]
      });
    else format.push(item);
  }
  // Adapters declaring asText render their fallback body together with the keyboard.
  if (needsText && !hasMarkdown(format) && !readable) return conflict('该消息没有可转换的 Markdown 正文');
  if (promote) {
    plan.converted = true;
    plan.actual = 'markdown';
    warnings.push({ code: 'MEDIA_USAGE_CONVERTED', message: hasMaterial ? '复用 Markdown 图片素材，按 Markdown 发送' : '为保留消息组合，按 Markdown 发送' });
  }
  const active = plan.actual === 'markdown' ? md : native;
  if (active?.available === true) inspection.supported = true;
  const attachments = format.filter(attachment).length;
  if (attachments && native?.available === false) return reject('MEDIA_USAGE_UNSUPPORTED', '该会话不支持普通图片');
  const inline = format.some(item => item.type === 'Markdown' && !images(item.value).next().done);
  if (needsImage && md?.mixedAttachments === false && attachments && inline) {
    return reject('MESSAGE_COMBINATION_UNSUPPORTED', 'Markdown 图片与独立附件无法在同一条消息中发送');
  }
  let reverse = false;
  for (const item of format) {
    if (item.type !== 'Markdown') continue;
    for (const node of images(item.value)) {
      const image = node.media;
      if (image?.kind === 'media-resource') {
        if (image.usage === 'message') reverse = true;
      } else if (image?.kind === 'media-source') {
        if (image.source.url && md?.externalUrl) {
          node.value = image.source.url;
          delete node.media;
        } else {
          estimated.uploads++;
          const data = image.source.data?.replace(/^base64:\/\//, '').replace(/=+$/, '');
          if (data && md?.maxBytes !== undefined && Math.floor((data.length * 3) / 4) > md.maxBytes) failure = 'MEDIA_TOO_LARGE';
        }
      }
    }
  }
  if (reverse || failure || (inline && md?.available === false) || (estimated.uploads && md?.upload === false)) {
    const fallback = strategy === 'fallback' && native?.available && captionedImage(format, rules?.image?.buttonGroup === true && !keys?.asText);
    if (!fallback)
      return reject(failure ?? 'MEDIA_USAGE_UNSUPPORTED', failure === 'MEDIA_TOO_LARGE' ? '图片超过平台大小限制' : '无法将该图片用于当前 Markdown 消息');
    inspection.estimated = { uploads: 0, quotaCost: 0 };
    inspection.supported = true;
    inspection.plan = { requested, actual: 'message', converted: true, degraded: true };
    warnings.push({ code: 'MEDIA_DEGRADED', message: '改为普通图片发送，无法保留 Markdown 排版和尺寸' });
    return { format: fallback, inspection };
  }
  if (md?.maxItems !== undefined) {
    inspection.estimated = estimateMaterials(estimated.uploads, md);
    if (estimated.uploads) warnings.push({ code: 'MEDIA_QUOTA_CONSUMPTION', message: '最多新增 ' + estimated.uploads + ' 张平台素材，缓存复用时可能更少' });
  }
  if (inspection.supported === null) warnings.push({ code: 'MEDIA_CAPABILITY_UNKNOWN', message: '平台未声明能力，实际限制以发送结果为准' });
  return { format, inspection };
}

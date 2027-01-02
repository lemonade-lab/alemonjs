import { needsMatrix } from './media-matrix.js';
import { portableFormat } from './format/markdown-render.js';
import type { DataEnums, DataMarkDown, DataButtonGroup } from '../types/index.js';
import type { MediaSourceInput, MediaCapability, DeliveryStrategy, MediaCapabilities, MediaErrorCode, MessageInspection } from '../types/media-resource.js';

type Part = DataMarkDown['value'][number];
const hasMarkdown = (items: DataEnums[]) => items.some(i => i.type === 'Markdown' || i.type === 'MarkdownOriginal');
const attachment = (i: DataEnums) => ['Image', 'ImageFile', 'ImageURL', 'Audio', 'Video', 'Attachment'].includes(i.type);

function* images(parts: Part[]): Generator<Extract<Part, { type: 'MD.image' }>> {
  for (const part of parts) {
    if (part.type === 'MD.image') { yield part; }
    if (part.type === 'MD.blockquote' && Array.isArray(part.value)) { yield* images(part.value); }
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
  if (item.type !== 'Image' && item.type !== 'ImageFile' && item.type !== 'ImageURL') { return; }
  let media = item.type === 'Image' ? item.media : undefined;

  if (media?.kind === 'media-resource' && media.usage !== 'markdown') { return; }
  if (!media) {
    const value = item.value;

    if (!value) { return; }
    if (item.type === 'ImageFile' || value.startsWith('file://')) { media = { kind: 'media-source', type: 'image', source: { filePath: value.replace(/^file:\/\//, '') } }; } else if (/^https?:\/\//i.test(value)) { media = { kind: 'media-source', type: 'image', source: { url: value } }; } else if (/^(?:(?:base64|buffer):\/\/)?[A-Za-z0-9+/]+=*$/.test(value)) { media = { kind: 'media-source', type: 'image', source: { data: value.replace(/^(base64|buffer):\/\//, '') } }; } else { return; }
  }
  const options = item.type === 'Image' ? item.options : undefined;

  return { type: 'Markdown', value: [{ type: 'MD.image', value: '', media, ...(options && { options }) }] };
}

// Keep legacy, directly usable messages off the capability RPC path.
export function needsPlan(items: DataEnums[], platform?: string) {
  const attachments = items.filter(attachment).length;

  if (needsMatrix(items, platform)) { return true; }
  // OneBot already accepts consecutive native segments, including multiple images.
  if (
    platform !== 'onebot'
    && (attachments > 1 || (attachments && hasMarkdown(items)) || items.some(i => isGroup(i) || i.type === 'Embed' || i.type === 'Select'))
  ) { return true; }

  return items.some(item => {
    if (item.type === 'Image' && item.media?.kind === 'media-resource' && item.media.usage !== 'message') { return true; }
    if (item.type !== 'Markdown') { return false; }
    for (const { media } of images(item.value)) {
      if (media?.kind === 'media-resource' ? media.usage !== 'markdown' : media?.source.url) { return true; }
      if (attachments || (platform && platform !== 'qq-bot') || (media && platform !== 'qq-bot')) { return true; }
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
    if (item.type !== 'Markdown') { return; }
    for (const part of item.value) {
      if (part.type === 'MD.image') {
        if (++count > 1 || (part.media?.kind === 'media-resource' ? part.media.usage !== 'message' : !part.media && !/^https?:\/\//i.test(part.value))) { return; }
        result.push({ type: 'Image', value: part.value, media: part.media });
      } else if (part.type === 'MD.newline') { result.push({ type: 'Text', value: '\n' }); } else if (part.type === 'MD.text' || part.type === 'MD.content' || part.type === 'MD.bold' || part.type === 'MD.italic') { result.push({ type: 'Text', value: part.value }); } else { return; }
    }
  }

  return count === 1 ? result : undefined;
}

// Only substitute local images when the target explicitly requires a URL.
// The callback reserves an object key, but never uploads during inspection.
type StageImage = (source: MediaSourceInput) => string;
function stageUrlOnlyImages(items: DataEnums[], rules: MediaCapabilities['combinations'], stage: StageImage) {
  const portable = rules?.portable;
  const external = portable && !portable.native.includes('image');

  if (!external && !rules?.httpsOnly?.includes('image') && !rules?.linkOnly?.includes('image')) {
    return items;
  }

  return items.map((item): DataEnums => {
    if (item.type === 'Markdown' && external) {
      for (const node of images(item.value)) {
        if (node.media?.kind === 'media-source' && !node.media.source.url) {
          node.value = stage(node.media.source);
          delete node.media;
        }
      }
    }
    if (!isImage(item)) {
      return item;
    }
    const part = inlineImage(item)?.value[0];

    if (part?.type !== 'MD.image' || part.media?.kind !== 'media-source' || part.media.source.url) {
      return item;
    }

    return { type: 'Image', value: stage(part.media.source), ...(item.type === 'Image' && item.options && { options: item.options }) };
  });
}

export function planMedia(
  items: DataEnums[],
  strategy: DeliveryStrategy,
  caps?: MediaCapabilities,
  failure?: MediaErrorCode,
  stage?: StageImage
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

  if (!['auto', 'strict', 'fallback'].includes(strategy)) { return reject('MESSAGE_CONVERSION_FAILED', 'Unknown delivery strategy'); }
  const rules = caps?.combinations;

  if (stage) {
    items = stageUrlOnlyImages(items, rules, stage);
  }
  if (rules?.portable) {
    try {
      const result = portableFormat(items, rules.portable.native, rules.portable.markdownImageUrl);

      if (strategy === 'strict' && result.converted) { return reject('MESSAGE_COMBINATION_UNSUPPORTED', '当前平台需要转换消息'); }
      inspection.supported = true;
      plan.actual = result.usesMarkdown ? 'markdown' : 'message';
      plan.converted = plan.degraded = result.converted;
      if (result.converted) { warnings.push({ code: 'MEDIA_DEGRADED', message: 'Markdown、交互组件或非原生附件将转换为普通消息' }); }

      return { format: result.format, inspection };
    } catch (error) {
      return reject('MESSAGE_COMBINATION_UNSUPPORTED', error instanceof Error ? error.message : '消息无法转换');
    }
  }
  const conflict = (reason: string) => reject('MESSAGE_COMBINATION_UNSUPPORTED', reason);
  const keys = rules?.buttonGroup;
  // For non-Markdown adapters preserve the original interactive groups when
  // extracting images. A group may be a card or separate request, not a label.
  const extract = keys?.placement && keys.placement !== 'markdown' && items.some(i => i.type === 'Markdown' && !images(i.value).next().done);
  const textButtons = items.some(i => attachment(i) && keys?.textFor?.includes(attachmentKind(i))) && items.some(isGroup);
  const labelButtons = keys?.placement === 'text' && items.some(isGroup);
  const asLink = (i: DataEnums) => attachment(i) && rules?.linkOnly?.includes(attachmentKind(i));
  const asLabel = (i: DataEnums) => keys?.placement && keys.placement !== 'markdown' && ((i.type === 'Select' && rules?.select?.asText) || (i.type === 'Embed' && rules?.embed?.asText));
  const convertMedia = items.some(asLink);
  const convertControls = items.some(asLabel);

  if (extract || textButtons || labelButtons || convertMedia || convertControls) {
    if (strategy === 'strict') { return conflict('该平台需要转换媒体或交互组件'); }
    try {
      items = items.flatMap(i => {
        if (asLink(i)) { return portableFormat([i], []).format; }
        if (asLabel(i)) { return portableFormat([i], ['image']).format; }
        if ((textButtons || labelButtons) && isGroup(i)) { return portableFormat([i], []).format; }
        if (extract && i.type === 'Markdown' && !images(i.value).next().done) { return portableFormat([i], ['image']).format; }

        return [i];
      });
    } catch (error) {
      return conflict(error instanceof Error ? error.message : '消息无法转换');
    }
    plan.converted = plan.degraded = true;
    if (extract && !hasMarkdown(items)) { plan.actual = 'message'; }
    if (convertMedia) { warnings.push({ code: 'MEDIA_DEGRADED', message: '此平台将非原生附件显示为公开链接' }); }
    if (convertControls) { warnings.push({ code: 'MEDIA_DEGRADED', message: '选择器或卡片将以可读内容展示' }); }
    if (textButtons || labelButtons) { warnings.push({ code: 'MEDIA_DEGRADED', message: '按钮将显示为文字，无法触发点击回调' }); }
    if (extract) { warnings.push({ code: 'MEDIA_DEGRADED', message: 'Markdown 图片将转换为独立图片，正文按普通文字展示' }); }
  }
  // A Meta quick reply cannot open a URL. Keep command buttons interactive
  // and render only link actions as public URLs in a text item.
  if (keys?.links === false && items.some(i => isGroup(i) && i.value.some(row => row.value.some(b => b.options?.type === 'link')))) {
    if (strategy === 'strict') { return conflict('链接按钮需要平台专用模板'); }
    try {
      items = items.flatMap((i): DataEnums[] => {
        if (!isGroup(i)) { return [i]; }
        const split = (links: boolean) => i.value.map(row => ({ ...row, value: row.value.filter(b => (b.options?.type === 'link') === links) })).filter(row => row.value.length);
        const links = split(true);

        if (!links.length) { return [i]; }
        const replies = split(false);
        const output = portableFormat([{ ...i, value: links }], []).format;

        if (replies.length) { output.push({ ...i, value: replies }); }

        return output;
      });
    } catch {
      return conflict('链接按钮需要有效的公开地址');
    }
    plan.converted = plan.degraded = true;
    warnings.push({ code: 'MEDIA_DEGRADED', message: '链接按钮将显示为文字网址，保留其他快捷回复' });
  }
  const groups = items.filter(isGroup);

  if (groups.length && keys?.placement === 'separate' && items.some(attachment)) { warnings.push({ code: 'MEDIA_SEPARATE', message: '附件与按钮将作为不同的内容项或消息发送' }); }
  const rows = groups.flatMap(g => g.value);
  const imageCount = items.filter(isImage).length;

  if (rules?.maxParts !== undefined && items.length > rules.maxParts) { return conflict('消息内容项超过平台上限 ' + rules.maxParts); }
  if (rules?.maxImages !== undefined && imageCount > rules.maxImages) { return conflict('图片数量超过平台上限 ' + rules.maxImages); }
  if (groups.length && keys?.maxImages !== undefined && imageCount > keys.maxImages) { return conflict('该平台的相册不能携带按钮组'); }
  for (const item of items) {
    if (!attachment(item) || !rules?.httpsOnly?.includes(attachmentKind(item))) { continue; }
    const value
      = item.type === 'Image' && item.media ? (item.media.kind === 'media-source' ? item.media.source.url : undefined) : 'value' in item ? item.value : undefined;

    if (
      item.type === 'ImageFile'
      || typeof value !== 'string'
      || !/^https:\/\//.test(value)
      || !URL.canParse(value)
      || new URL(value).username
      || new URL(value).password
    ) { return conflict('此平台要求不含账号密码的 HTTPS 媒体地址'); }
  }
  for (const group of groups) {
    const buttons = group.value.flatMap(row => row.value);

    if (keys?.maxButtons !== undefined && (!buttons.length || buttons.length > keys.maxButtons)) { return conflict('每组需要 1 至 ' + keys.maxButtons + ' 个按钮'); }
    for (const b of buttons) {
      if (keys?.permissions === false && b.options?.permission) { return conflict('此平台不支持按钮权限'); }
      if (b.options?.type === 'link') {
        if (keys?.callbackBytes !== undefined && !/^(?:https?|tg):\/\//i.test(b.options.data ?? '')) { return conflict('按钮链接无效'); }
      } else if (keys?.callbackBytes !== undefined && Buffer.byteLength(b.options?.data ?? b.value) > keys.callbackBytes) { return conflict('按钮回调数据超过字节限制'); }
    }
  }
  if (keys?.placement && keys.placement !== 'markdown' && items.every(i => isGroup(i) || isImage(i) || i.type === 'Text')) { inspection.supported = true; }
  if (keys?.maxRows !== undefined && rows.length > keys.maxRows) { return conflict('按钮组合计最多支持 ' + keys.maxRows + ' 行'); }
  if (keys?.maxColumns !== undefined && rows.some(row => row.value.length > keys.maxColumns)) { return conflict('每行最多支持 ' + keys.maxColumns + ' 个按钮'); }
  const buttons = groups.length > 0 && !keys?.asText;

  if (buttons && items.every(isGroup) && keys?.placement === 'markdown') { plan.actual = 'markdown'; }
  const files = items.filter(attachment);
  const material = (i: DataEnums) => i.type === 'Image' && i.media?.kind === 'media-resource' && i.media.usage === 'markdown';
  const standalone = files.filter(i => !material(i));
  const hasMaterial = files.some(material);
  const plainMarkdown = requested === 'markdown' && md?.available === false && keys?.asText;
  const markdown = (requested === 'markdown' && !plainMarkdown) || hasMaterial;
  const inlineBefore = items.some(i => i.type === 'Markdown' && !images(i.value).next().done);

  if (native?.maxAttachments !== undefined && standalone.length > native.maxAttachments) { return conflict('每条消息最多支持 ' + native.maxAttachments + ' 个独立附件，请分开发送'); }
  if (md?.mixedAttachments === false && standalone.length && (inlineBefore || hasMaterial)) { return conflict('Markdown 图片与独立附件无法在同一条消息中发送'); }
  const needsImage = standalone.some(i => isImage(i) && ((buttons && rules?.image?.buttonGroup === false) || (markdown && rules?.image?.markdown === false)));
  const needsText = buttons && !markdown && !files.length && items.some(i => !isGroup(i)) && rules?.text?.buttonGroup === false;
  const promote = hasMaterial || needsImage || needsText;

  if (hasMaterial && (strategy === 'strict' || !md?.compatibleWith?.includes('message') || md.available === false)) { return reject('MEDIA_USAGE_UNSUPPORTED', 'Media resource was prepared for a different usage; Markdown conversion is unavailable'); }
  if ((needsImage || needsText) && (strategy === 'strict' || md?.available !== true || (needsImage && !md.compatibleWith?.includes('message')))) { return conflict('该组合需要转换为 Markdown，请检查发送策略与目标能力'); }
  if (
    buttons
    && (markdown || promote || items.every(isGroup))
    && (rules?.markdown?.buttonGroup === false || (promote && rules?.markdown?.buttonGroup !== true && !hasMaterial))
  ) { return conflict('当前目标不支持 Markdown 与按钮组组合'); }
  for (const file of standalone) {
    if (needsImage && isImage(file)) { continue; }
    const rule = rules?.[attachmentKind(file)];

    if (buttons && rule?.buttonGroup === false) { return conflict('该附件无法与按钮组一起发送，请分开发送'); }
    if ((markdown || promote) && rule?.markdown === false) { return conflict('该附件无法保留 Markdown 正文，请分开发送'); }
  }
  const readable
    = plainMarkdown
    || (groups.length && keys?.asText)
    || items.some(i => (i.type === 'Select' && rules?.select?.asText) || (i.type === 'Embed' && rules?.embed?.asText));

  if (readable) {
    if (strategy === 'strict') { return conflict('当前目标只能将部分组件转为文字'); }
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

      if (!image) { return conflict('需要图片原始地址、文件或 Markdown 素材，无法转换普通附件凭据'); }
      format.push(image);
    } else if (needsText && ((item.type === 'Select' && rules?.select?.asText) || (item.type === 'Embed' && rules?.embed?.asText))) {
      try {
        for (const piece of portableFormat([item], ['image']).format) {
          if (piece.type === 'Text') { format.push({ type: 'Markdown', value: [{ type: 'MD.content', value: piece.value }] }); } else {
            const image = inlineImage(piece);

            if (!image) { return conflict('无法保留卡片内容'); }
            format.push(image);
          }
        }
      } catch {
        return conflict('无法转换交互组件');
      }
    } else if (needsText && item.type === 'Text') { format.push({ type: 'Markdown', value: [{ type: 'MD.content', value: item.value }] }); } else if (needsText && item.type === 'Link') { format.push({ type: 'Markdown', value: [{ type: 'MD.link', value: { text: item.value, url: item.options?.link } }] }); } else if (needsText && item.type === 'Mention') {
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
    } else { format.push(item); }
  }
  // Adapters declaring asText render their fallback body together with the keyboard.
  if (needsText && !hasMarkdown(format) && !readable) { return conflict('该消息没有可转换的 Markdown 正文'); }
  if (promote) {
    plan.converted = true;
    plan.actual = 'markdown';
    warnings.push({ code: 'MEDIA_USAGE_CONVERTED', message: hasMaterial ? '复用 Markdown 图片素材，按 Markdown 发送' : '为保留消息组合，按 Markdown 发送' });
  }
  const active = plan.actual === 'markdown' ? md : native;

  if (active?.available === true) { inspection.supported = true; }
  const attachments = format.filter(attachment).length;

  if (attachments && native?.available === false) { return reject('MEDIA_USAGE_UNSUPPORTED', '该会话不支持普通图片'); }
  const inline = format.some(item => item.type === 'Markdown' && !images(item.value).next().done);

  if (needsImage && md?.mixedAttachments === false && attachments && inline) {
    return reject('MESSAGE_COMBINATION_UNSUPPORTED', 'Markdown 图片与独立附件无法在同一条消息中发送');
  }
  let reverse = false;

  for (const item of format) {
    if (item.type !== 'Markdown') { continue; }
    for (const node of images(item.value)) {
      const image = node.media;

      if (image?.kind === 'media-resource') {
        if (image.usage === 'message') { reverse = true; }
      } else if (image?.kind === 'media-source') {
        if (image.source.url && md?.externalUrl) {
          node.value = image.source.url;
          delete node.media;
        } else {
          const data = image.source.data?.replace(/^base64:\/\//, '').replace(/=+$/, '');
          const tooLarge = data && md?.maxBytes !== undefined && Math.floor((data.length * 3) / 4) > md.maxBytes;

          if (stage && md?.externalUrl && md.available !== false && (md.upload === false || tooLarge)) {
            node.value = stage(image.source);
            delete node.media;
          } else {
            estimated.uploads++;
            if (tooLarge) {
              failure = 'MEDIA_TOO_LARGE';
            }
          }
        }
      }
    }
  }
  if (reverse || failure || (inline && md?.available === false) || (estimated.uploads && md?.upload === false)) {
    const fallback = strategy === 'fallback' && native?.available && captionedImage(format, rules?.image?.buttonGroup === true && !keys?.asText);

    if (!fallback) { return reject(failure ?? 'MEDIA_USAGE_UNSUPPORTED', failure === 'MEDIA_TOO_LARGE' ? '图片超过平台大小限制' : '无法将该图片用于当前 Markdown 消息'); }
    inspection.estimated = { uploads: 0, quotaCost: 0 };
    inspection.supported = true;
    inspection.plan = { requested, actual: 'message', converted: true, degraded: true };
    warnings.push({ code: 'MEDIA_DEGRADED', message: '改为普通图片发送，无法保留 Markdown 排版和尺寸' });

    return { format: fallback, inspection };
  }
  if (md?.maxItems !== undefined) {
    inspection.estimated = estimateMaterials(estimated.uploads, md);
    if (estimated.uploads) { warnings.push({ code: 'MEDIA_QUOTA_CONSUMPTION', message: '最多新增 ' + estimated.uploads + ' 张平台素材，缓存复用时可能更少' }); }
  }
  if (inspection.supported === null) { warnings.push({ code: 'MEDIA_CAPABILITY_UNKNOWN', message: '平台未声明能力，实际限制以发送结果为准' }); }

  return { format, inspection };
}

// Only a single recoverable image with a lossless caption may be split.
// The original keyboard is submitted only after the image receipt succeeds.
export function recoverImage(items: DataEnums[], caps: MediaCapabilities | undefined, reason: MediaErrorCode, allowSplit: boolean) {
  const controls = items.filter(isGroup);

  if (allowSplit && controls.length && caps?.combinations?.image?.buttonGroup === false && caps?.usages?.message?.available) {
    const body = items.filter(i => !isGroup(i));
    const plain = body.filter(isImage);
    const native
      = plain.length === 1
      && body.every(i => i.type === 'Text' || i === plain[0])
      && !(plain[0].type === 'Image' && plain[0].media?.kind === 'media-resource' && plain[0].media.usage === 'markdown');
    const decision = native ? planMedia(body, 'strict', caps) : planMedia(body, 'fallback', caps, reason);

    if (!decision.error && decision.inspection.plan.actual === 'message') {
      decision.inspection.plan.degraded = true;

      return { decision, controls };
    }
  }

  return { decision: planMedia(items, 'fallback', caps, reason), controls: undefined };
}

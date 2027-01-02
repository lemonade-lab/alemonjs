import type { DataEnums } from '../../types/index.js';
import type { MediaCapabilities, PortableMedia } from '../../types/media-resource.js';
import type { DataMarkDown, DataMarkdownBlockquote } from '../../types/message/markdown.js';

/**
 * 将完整引用块渲染为 Markdown（也可作为纯文本降级）。
 * 子节点由平台递归渲染，保留平台自己的链接、mention 和样式规则。
 * 两侧空行隔离相邻段落；内部空行也必须带引用标记。
 */
export const renderMarkdownBlockquote = (value: DataMarkdownBlockquote['value'], renderChildren: (items: DataMarkDown['value']) => string): string => {
  const content = typeof value === 'string' ? value : renderChildren(value).replace(/^\n+|\n+$/g, '');

  // 显式空引用仍保留；非空子节点全部被过滤后，不再生成空壳。
  if (Array.isArray(value) && value.length > 0 && !content.trim()) {
    return '';
  }
  const quoted = content
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => (line ? `> ${line}` : '>'))
    .join('\n');

  return `\n\n${quoted}\n\n`;
};

const blockTypes = new Set(['MD.title', 'MD.subtitle', 'MD.list', 'MD.code', 'MD.divider', 'MD.blockquote']);

/** 块级节点负责隔离相邻正文；行内节点保持直接拼接。 */
export const joinMarkdownParts = (items: readonly { type: string }[], parts: readonly string[]): string => {
  let content = '';

  parts.forEach((part, index) => {
    if (part && blockTypes.has(items[index].type)) {
      content = content.replace(/\n*$/, '\n\n') + part.replace(/^\n+|\n+$/g, '') + '\n\n';
    } else {
      content += part;
    }
  });

  return content;
};

/** 无原生 Markdown 渲染器的平台使用的可读文本降级，递归保留引用内容。 */
export const markdownToPlainText = (items: DataMarkDown['value'], hideUnsupported?: boolean | number): string => {
  if (Number(hideUnsupported) >= 4) {
    return '';
  }

  return joinMarkdownParts(
    items,
    items.map(item => {
      switch (item.type) {
        case 'MD.blockquote':
          return renderMarkdownBlockquote(item.value, children => markdownToPlainText(children, hideUnsupported));
        case 'MD.newline':
          return '\n';
        case 'MD.divider':
          return hideUnsupported ? '' : '\n---\n';
        case 'MD.link':
          if (Number(hideUnsupported) >= 3) {
            return '';
          }
          if (Number(hideUnsupported) >= 2) {
            return item.value.url ?? item.value.text;
          }

          return item.value.url ? `${item.value.text} (${item.value.url})` : item.value.text;
        case 'MD.list':
          return '\n' + item.value.map(li => (typeof li.value === 'string' ? `- ${li.value}` : `${li.value.index}. ${li.value.text ?? ''}`)).join('\n') + '\n';
        case 'MD.image':
          return hideUnsupported ? '' : '[图片]';
        case 'MD.mention':
          return item.value === 'everyone' ? '@所有人' : `@${item.value ?? ''}`;
        case 'MD.button':
          if (Number(hideUnsupported) >= 3) {
            return '';
          }

          return Number(hideUnsupported) >= 2 ? item.options?.data || item.value : item.value;
        default:
          return item.value;
      }
    })
  );
};

function publicLink(value: string) {
  // Reject C0 controls before URL parsing can silently strip them.
  const printable = /^[\x20-\uFFFF]+$/.test(value);

  if (/^https?:\/\/[^/\\\s]/i.test(value) && !/[\s\\]/.test(value) && printable && URL.canParse(value)) {
    const url = new URL(value);

    if (!url.username && !url.password) { return url.href; }
  }
  throw new Error('此平台需要可展示的 HTTP(S) 链接');
}

function button({ value, options }: { value: string; options?: { type?: string; data?: string } }) {
  const data = options?.data;

  if (!value?.trim()) { throw new Error('缺少按钮文字'); }
  if (options?.type === 'link') { return value + ' ' + publicLink(data || ''); }
  if (options?.type !== 'call' && data?.startsWith('/') && data !== value) { return value + ' ' + data; }

  return value;
}

const labels = { image: '图片', audio: '音频', video: '视频', attachment: '文件' };

// Pure and idempotent: the planner and the legacy send actions share the same encoder.
export function portableFormat(items: DataEnums[], native: PortableMedia[], markdownImageUrl = false) {
  const format: DataEnums[] = [];
  let converted = false;
  let usesMarkdown = false;
  let separate = false;

  function push(item: DataEnums) {
    if (separate && item.type === 'Text') { item = { ...item, value: '\n' + item.value }; }
    separate = false;
    // Matrix and the WeChat transports send each node separately.
    const last = format.at(-1);

    if (last?.type === 'Text' && item.type === 'Text') {
      format[format.length - 1] = { ...last, value: last.value + item.value };
    } else { format.push(item); }
  }
  function block(value: string) {
    if (!value.trim()) { throw new Error('组件缺少可展示的内容'); }
    converted = true;
    push({ type: 'Text', value: (format.length && !separate ? '\n' : '') + value });
    separate = true;
  }
  function markdown(parts: DataMarkDown['value']) {
    let pending: DataMarkDown['value'] = [];

    function flush() {
      const value = markdownToPlainText(pending);

      if (value) { push({ type: 'Text', value }); }
      pending = [];
    }
    for (const part of parts) {
      if (part.type === 'MD.image') {
        flush();
        visit({ type: 'Image', value: part.value, media: part.media });
      } else if (part.type === 'MD.button') {
        flush();
        block(button(part));
      } else if (part.type === 'MD.blockquote' && Array.isArray(part.value) && containsMedia(part.value)) {
        flush();
        markdown(part.value);
      } else { pending.push(part); }
    }
    flush();
  }
  function containsMedia(parts: DataMarkDown['value']): boolean {
    return parts.some(
      part => part.type === 'MD.image' || part.type === 'MD.button' || (part.type === 'MD.blockquote' && Array.isArray(part.value) && containsMedia(part.value))
    );
  }
  function visit(item: DataEnums) {
    switch (item.type) {
      case 'Image':
      case 'ImageURL':
      case 'ImageFile':
      case 'Audio':
      case 'Video':
      case 'Attachment': {
        const kind = item.type === 'Audio' ? 'audio' : item.type === 'Video' ? 'video' : item.type === 'Attachment' ? 'attachment' : 'image';
        const media = item.type === 'Image' ? item.media : undefined;

        if (media?.kind === 'media-resource') { throw new Error('无法转换平台专属素材'); }
        if (native.includes(kind)) { push(item); } else {
          if (item.type === 'ImageFile') { throw new Error('此平台不能直接发送本地图片'); }
          const url = publicLink(media ? media.source.url || '' : item.value);

          if (kind === 'image' && markdownImageUrl) {
            converted = usesMarkdown = true;
            push({ type: 'ImageURL', value: url });
          } else { block(labels[kind] + ' ' + url); }
        }
        break;
      }
      case 'BT.group':
      case 'ButtonGroup':
        if (!item.value.length || item.value.some(row => !row.value.length)) { throw new Error('Empty button group requires a native media/card implementation'); }
        block(item.value.map(row => row.value.map(button).join(' ｜ ')).join('\n'));
        break;
      case 'Select':
        block([item.options?.placeholder, ...item.value.map(o => [o.label, o.description].filter(Boolean).join(' · '))].filter(Boolean).join('\n'));
        break;
      case 'Embed': {
        const v = item.value;

        block(
          [
            v.author?.name,
            v.author?.url && publicLink(v.author.url),
            v.title,
            v.description,
            v.url && publicLink(v.url),
            ...(v.fields?.map(f => f.name + '：' + f.value) ?? []),
            v.footer?.text
          ]
            .filter(Boolean)
            .join('\n') || (v.image || v.thumbnail ? '图片' : '')
        );
        for (const url of new Set([v.image, v.thumbnail])) { if (url) { visit({ type: 'ImageURL', value: publicLink(url) }); } }
        break;
      }
      case 'Markdown':
        converted = true;
        markdown(item.value);
        break;
      case 'MarkdownOriginal':
        converted = true;
        push(item);
        break;
      case 'Text':
      case 'Mention':
      case 'Link':
        push(item);
        break;
      default:
        throw new Error('Unsupported content requires a native media/card implementation');
    }
  }
  items.forEach(visit);
  if (items.length && !format.length) { throw new Error('消息没有可发送的内容'); }

  return { format, converted, usesMarkdown };
}

export function createPortableFormat(native: PortableMedia[], markdownImageUrl = false) {
  const operations = { upload: false, list: false, delete: false };
  const capabilities: MediaCapabilities = {
    usages: { message: { ...operations, available: true }, markdown: { ...operations, available: false } },
    combinations: { portable: { native, markdownImageUrl }, buttonGroup: { asText: true }, select: { asText: true }, embed: { asText: true } }
  };

  return { capabilities, convert: (items: DataEnums[]) => portableFormat(items, native, markdownImageUrl).format };
}

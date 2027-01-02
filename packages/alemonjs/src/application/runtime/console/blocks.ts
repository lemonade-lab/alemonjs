import { getConfigValue } from '../../../common/config.js';
import {
  deliveryLimit,
  imageDelivery,
  qqCombination,
  buttonRows,
  markdownImageSize,
  splitBubbles,
  validMentionId,
  imageBlock,
  type ImageBlock
} from './bubbles.js';
import { readFile } from 'node:fs/promises';
import type { ReplyBlock } from '../../../types/console-design.js';
import type { FlowPart } from '../../../types/workflow.js';
import { Format } from '../../format/message-format.js';
import { Media, MediaPreparationError, prepareMessageMedia, needsMediaPreparation } from '../../media.js';
import type { ActionTarget } from '../../../types/index.js';

import { assetFile, assetPattern, check } from './storage.js';
import { substitute, type Values } from './variables.js';

// Proactive sends bypass useMessage. Resolve Markdown media for the actual account and destination.
export async function directFormat(format: Format, platform: string, target: ActionTarget) {
  const items = format.value;

  if (!needsMediaPreparation(items, platform)) { return items; }
  try {
    return (await prepareMessageMedia(items, { Platform: platform, BotId: target.BotId }, target)).format;
  } catch (error) {
    if (error instanceof MediaPreparationError && error.reason === 'MESSAGE_COMBINATION_UNSUPPORTED') { check(false, error.message); }
    check(false, '平台未能生成图片引用，请检查素材权限或使用图片 URL', 502);
  }
}

// Render once in message order. Only a dry run retains the display payload.
export async function composeBlocks(
  blocks: ReplyBlock[],
  values: Values,
  options: {
    platform?: string;
    userId?: string;
    avatar?: () => Promise<Buffer | undefined>;
    direct?: boolean;
    preview?: { remaining: number };
    clippedCaption?: (keys: readonly string[]) => string | undefined;
    fallback?: () => void;
  }
) {
  const format = Format.create();
  const parts: FlowPart[] = [];
  const addText = (text: string, style?: Extract<ReplyBlock, { type: 'text' }>['style']) => {
    if (!text) {
      return;
    }
    if (options.preview) {
      parts.push({ type: 'text', value: text });
    } else {
      format.addText(text, style ? { style } : undefined);
    }
  };

  const addPicture = async (block: ImageBlock, md?: ReturnType<typeof Format.createMarkdown>, size?: ReturnType<typeof markdownImageSize>) => {
    const caption = (text: string) => (md && !options.preview ? md.addContent(text) : addText(text));

    if (block.type === 'image') {
      const source = block.image;
      const asset = assetPattern.test(source);

      if (options.preview) { parts.push({ type: 'image', value: source }); } else if (md) { md.addImage(asset ? Media.image({ filePath: assetFile(source) }) : source, size); } else if (options.direct) { format.addImage(asset ? await readFile(assetFile(source)) : source); } else { format.addImage(Media.image(asset ? { filePath: assetFile(source) } : { url: source })); }

      return;
    }
    try {
      const { renderCanvas } = await import('./render.js');
      const { png, clipped, clippedKeys } = await renderCanvas(block.canvas, values, options.avatar);

      if (options.preview) {
        options.preview.remaining -= png.length;
        check(options.preview.remaining >= 0, '预览图片总计超过 12 MB，请缩小画布');
        parts.push({ type: 'canvas', value: png.toString('base64'), clipped });
      } else if (md) {
        md.addImage(Media.image({ data: png.toString('base64'), name: 'canvas.png' }), size);
      } else { format.addImage(png); }
      const extra = clipped && options.clippedCaption?.(clippedKeys);

      if (extra) { caption(extra); }
    } catch (error) {
      if (!options.fallback) { throw error; }
      options.fallback();
      caption(block.canvas.layers.flatMap(l => (l.type === 'text' ? [substitute(l.text, values)] : [])).join('\n') || '图片暂时不可用');
    }
  };

  for (const block of blocks) {
    switch (block.type) {
      case 'mention': {
        const id = block.userId ?? options.userId;

        if (id) {
          if (options.preview) { parts.push({ type: 'mention', value: id }); } else { format.addMention(id); }
        }
        break;
      }
      case 'text':
        addText(substitute(block.text, values), block.style);
        break;
      case 'markdown': {
        if (!block.items) {
          const text = substitute(block.text, values);

          if (options.preview) { addText(text); } else { format.addMarkdownOriginal(text); }
          break;
        }
        const md = Format.createMarkdown();
        let remaining = 16000;

        for (const part of block.items) {
          const text = 'text' in part ? substitute(part.text, values) : '';

          remaining -= text.length;
          check(remaining >= 0, 'Markdown 展开后过长');
          if (part.kind === 'sender' || part.kind === 'mention' || part.kind === 'everyone') {
            const id = part.kind === 'mention' ? part.userId : part.kind === 'sender' ? options.userId : 'everyone';

            if (!id || (part.kind !== 'everyone' && !validMentionId(id))) { continue; }
            if (options.preview) { parts.push({ type: 'mention', value: part.kind === 'everyone' ? '所有人' : id }); } else { md.addMention(id); }
            continue;
          }
          if (part.kind === 'image') {
            await addPicture(imageBlock(part), md, markdownImageSize(part));
            continue;
          }
          if (options.preview) {
            addText(part.kind === 'newline' ? '\n' : part.kind === 'divider' ? '────' : part.kind === 'link' ? text + ' · ' + part.url : text);
            continue;
          }
          switch (part.kind) {
            case 'raw':
              md.addContent(text);
              break;
            case 'text':
              md.addText(text);
              break;
            case 'title':
              md.addTitle(text);
              break;
            case 'subtitle':
              md.addSubtitle(text);
              break;
            case 'bold':
              md.addBold(text);
              break;
            case 'italic':
              md.addItalic(text);
              break;
            case 'strike':
              md.addStrikethrough(text);
              break;
            case 'quote':
              md.addBlockquote(text);
              break;
            case 'code':
              md.addCode(text);
              break;
            case 'list':
              md.addList(...text.split('\n'));
              break;
            case 'newline':
              md.addNewline();
              break;
            case 'divider':
              md.addDivider();
              break;
            case 'link':
              md.addLink(text, part.url);
              break;
            case 'button':
              md.addButton(text, { type: 'command', data: part.command });
              break;
          }
        }
        if (!options.preview && md.value.value.length) { format.addMarkdown(md); }
        break;
      }
      case 'link': {
        const label = substitute(block.text, values);

        if (options.preview) { addText(label + ' · ' + block.url); } else { format.addLink(label, { link: block.url }); }
        break;
      }
      case 'audio':
      case 'video':
      case 'attachment':
        if (options.preview) { addText('[' + { audio: '音频', video: '视频', attachment: '附件' }[block.type] + '] ' + block.url); } else if (block.type === 'audio') { format.addAudio(block.url); } else if (block.type === 'video') { format.addVideo(block.url); } else { format.addAttachment(block.url); }
        break;
      case 'buttons': {
        const rows = buttonRows(block);

        if (options.preview) { addText(rows.map(row => row.items.map(x => '[' + x.label + ']').join(' ')).join('\n')); } else {
          const group = Format.createButtonGroup();

          for (const row of rows) {
            group.addRow();
            for (const button of row.items) {
              group.addButton(button.label, button.value, { type: button.kind, rawData: {} });
            }
          }
          format.addButtonGroup(group);
        }
        break;
      }
      case 'select': {
        if (options.preview) { addText(block.placeholder + ' · ' + block.items.map(x => x.label).join(' / ')); } else {
          const select = Format.createSelect().setCustomId(block.customId).setPlaceholder(block.placeholder);

          for (const option of block.items) {
            select.addOption(option.label, option.value);
          }
          format.addSelect(select);
        }
        break;
      }
      case 'embed': {
        const title = substitute(block.title, values);
        const description = substitute(block.text, values);

        if (options.preview) { addText(title + '\n' + description); } else { format.addEmbed({ title, description }); }
        break;
      }
      case 'image':
      case 'canvas':
        await addPicture(block);
        break;
    }
  }

  return { format, parts };
}

export async function composeBubbles(blocks: ReplyBlock[], values: Values, options: Parameters<typeof composeBlocks>[2]) {
  const messages: Awaited<ReturnType<typeof composeBlocks>>[] = [];
  let platform = options.platform ?? '';

  if (platform === 'qq-bot') {
    const cfg = getConfigValue();

    if ((cfg?.['@alemonjs/qq-bot']?.markdownToText ?? cfg?.['qq-bot']?.markdownToText) === true) { platform = 'qq-text'; }
  }
  const groups = splitBubbles(blocks).flatMap(group => imageDelivery(group, platform, options.direct).groups);

  check(groups.length <= deliveryLimit, `兼容发送拆分后超过 ${deliveryLimit} 条消息，请减少图片或气泡`);
  if (platform === 'qq-bot') {
    for (const group of groups) {
      const { error } = qqCombination(group);

      if (error) { check(false, error); }
    }
  }
  // Splitting must not reset the expansion budget of the original Markdown.
  for (const block of blocks) {
    if (block.type !== 'markdown' || !block.items?.some(p => p.kind === 'image')) { continue; }
    let remaining = 16000;

    for (const part of block.items) {
      if ('text' in part) { remaining -= substitute(part.text, values).length; }
      check(remaining >= 0, 'Markdown 展开后过长');
    }
  }
  for (const group of groups) {
    const message = await composeBlocks(group, values, options);

    if (options.preview ? message.parts.length : message.format.value.length) { messages.push(message); }
  }

  return messages;
}

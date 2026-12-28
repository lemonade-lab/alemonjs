import type { ReplyBlock, MarkdownPart } from '../../../types/console-design.js';

// Persist only boundaries so existing flat rules stay a single message.
// Strip markers inside each editor: moving the first block cannot move a boundary.
export function splitBubbles(blocks: ReplyBlock[]) {
  const list: ReplyBlock[][] = [];
  for (const { newBubble, ...block } of blocks) {
    if (newBubble || !list.length) list.push([]);
    list[list.length - 1].push(block);
  }
  return list;
}
export function joinBubbles(list: ReplyBlock[][]): ReplyBlock[] {
  return list.flatMap((blocks, i) => blocks.map((block, j) => (i && j === 0 ? { ...block, newBubble: true as const } : block)));
}

// Single-row groups keep the original wire shape. Zero-sized rows only exist in drafts.
export function buttonRows(group: Extract<ReplyBlock, { type: 'buttons' }>) {
  let offset = 0;
  return (group.rowSizes ?? [group.items.length]).map(size => {
    const start = offset;
    offset += size;
    return { start, items: group.items.slice(start, offset) };
  });
}

export const markdownLimit = 32;
export type MarkdownBlock = Extract<ReplyBlock, { type: 'markdown' }>;
export function markdownParts(block: MarkdownBlock): MarkdownPart[] {
  return block.items ?? [{ kind: 'raw', text: block.text }];
}
// Proactive messages have no sender and only accept explicit individual IDs in groups.
export function invalidMention(block: ReplyBlock, privateChat = false) {
  if (block.type === 'mention') return privateChat || !block.userId;
  return block.type === 'markdown' && block.items?.some(p => p.kind === 'sender' || p.kind === 'everyone' || (privateChat && p.kind === 'mention'));
}
export function validMentionId(id: string) {
  return /^[^\s<>"'&]{1,128}$/u.test(id) && !/^@?(all|everyone|here)$/i.test(id);
}

export type ImageBlock = Extract<ReplyBlock, { type: 'canvas' | 'image' }>;
export type MarkdownImage = Extract<MarkdownPart, { kind: 'image' }>;
// QQ Bot uses 208 × 320 for a URL without dimensions. Designs default to
// their original size. Placement never changes the source canvas.
export function markdownImageSize(part: MarkdownImage) {
  const defaults = 'canvas' in part ? part.canvas : { width: 208, height: 320 };
  return { width: part.width ?? defaults.width, height: part.height ?? defaults.height };
}
export function validImageSize(part: MarkdownImage) {
  return [part.width, part.height].every(n => n === undefined || (Number.isSafeInteger(n) && n > 0));
}
export function imageBlock(part: MarkdownImage): ImageBlock {
  return 'canvas' in part ? { type: 'canvas', canvas: part.canvas } : { type: 'image', image: part.url };
}
export function markdownImage(image: ImageBlock): MarkdownImage {
  return image.type === 'canvas' ? { kind: 'image', canvas: image.canvas } : { kind: 'image', url: image.image };
}
export function imagesIn(block: ReplyBlock): ImageBlock[] {
  if (block.type === 'markdown') return block.items?.flatMap(p => (p.kind === 'image' ? [imageBlock(p)] : [])) ?? [];
  return block.type === 'canvas' || block.type === 'image' ? [block] : [];
}

export const deliveryLimit = 16;
const isAttachment = (b: ReplyBlock) => ['image', 'canvas', 'audio', 'video', 'attachment'].includes(b.type);

// Shared by the editor preview and all console send paths. A segment-capable
// adapter can preserve the order in one send. Attachment adapters cannot.
export function imageDelivery(blocks: ReplyBlock[], platform: string) {
  if (!blocks.some(b => b.type === 'markdown' && b.items?.some(p => p.kind === 'image'))) return { mode: 'unchanged', groups: [blocks] } as const;
  const segments = platform === 'onebot' || platform === 'milky';
  const mixedQQ = platform === 'qq-bot' && blocks.some(isAttachment);
  if (!segments && !mixedQQ && !['qq-text', 'discord', 'telegram', 'kook'].includes(platform)) return { mode: 'inline', groups: [blocks] } as const;

  const messages: ReplyBlock[][] = [];
  let current: ReplyBlock[] = [];
  function flush() {
    if (current.length) messages.push(current);
    current = [];
  }
  function append(block: ReplyBlock) {
    if (!segments && isAttachment(block)) {
      flush();
      messages.push([block]);
    } else current.push(block);
  }
  for (const block of blocks) {
    if (block.type !== 'markdown' || !block.items?.some(p => p.kind === 'image')) {
      append(block);
      continue;
    }
    let items: MarkdownPart[] = [];
    for (const part of block.items) {
      if (part.kind !== 'image') items.push(part);
      else {
        if (items.length) append({ type: 'markdown', items });
        items = [];
        append(imageBlock(part));
      }
    }
    if (items.length) append({ type: 'markdown', items });
  }
  flush();
  return { mode: segments ? 'segments' : 'separate', groups: messages } as const;
}

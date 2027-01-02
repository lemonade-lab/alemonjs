import type { ReplyBlock, MarkdownPart } from '../../../types/console-design.js';

// Persist only boundaries so existing flat rules stay a single message.
// Strip markers inside each editor: moving the first block cannot move a boundary.
export function splitBubbles(blocks: ReplyBlock[]) {
  const list: ReplyBlock[][] = [];

  for (const { newBubble, ...block } of blocks) {
    if (newBubble || !list.length) { list.push([]); }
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
  if (block.type === 'mention') { return privateChat || !block.userId; }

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
  if (block.type === 'markdown') { return block.items?.flatMap(p => (p.kind === 'image' ? [imageBlock(p)] : [])) ?? []; }

  return block.type === 'canvas' || block.type === 'image' ? [block] : [];
}

export const deliveryLimit = 16;
const isAttachment = (b: ReplyBlock) => ['image', 'canvas', 'audio', 'video', 'attachment'].includes(b.type);

export const multipleAttachments = (blocks: ReplyBlock[]) => blocks.filter(isAttachment).length > 1;

// Shared by the editor preview and all console send paths. A segment-capable
// adapter can preserve the order in one send. Attachment adapters cannot.
export function imageDelivery(blocks: ReplyBlock[], platform: string, direct = false) {
  const inline = blocks.some(b => b.type === 'markdown' && b.items?.some(p => p.kind === 'image'));
  const qq = platform === 'qq-bot' || platform === 'qq-text';

  if (!inline) {
    if (
      !(qq || (platform === 'telegram' && (blocks.some(b => b.type === 'buttons') || blocks.filter(isAttachment).length > 10)))
      || !multipleAttachments(blocks)
    ) { return { mode: 'unchanged', groups: [blocks] } as const; }
    // Keep captions and buttons with their image. Start a new delivery only
    // when a second attachment would otherwise be lost.
    const groups: ReplyBlock[][] = [[]];
    let attached = false;

    for (const block of blocks) {
      if (isAttachment(block)) {
        if (attached) { groups.push([]); }
        attached = true;
      }
      groups[groups.length - 1].push(block);
    }

    return { mode: 'separate', groups } as const;
  }
  // Keep a single inline photo, caption and keyboard in one direct message.
  const singlePhoto
    = direct
    && platform === 'telegram'
    && blocks.reduce((n, b) => n + (isAttachment(b) ? 1 : b.type === 'markdown' ? b.items?.filter(x => x.kind === 'image').length ?? 0 : 0), 0) === 1;
  const segments = singlePhoto || platform === 'onebot' || platform === 'milky' || (direct && !qq && !['telegram', 'discord', 'kook'].includes(platform));
  const mixedQQ = platform === 'qq-bot' && blocks.some(isAttachment);

  if (!segments && !mixedQQ && !['qq-text', 'discord', 'telegram', 'kook'].includes(platform)) { return { mode: 'inline', groups: [blocks] } as const; }

  const messages: ReplyBlock[][] = [];
  let current: ReplyBlock[] = [];

  function flush() {
    if (current.length) { messages.push(current); }
    current = [];
  }
  function append(block: ReplyBlock) {
    if (!segments && isAttachment(block)) {
      flush();
      messages.push([block]);
    } else { current.push(block); }
  }
  for (const block of blocks) {
    if (block.type !== 'markdown' || !block.items?.some(p => p.kind === 'image')) {
      append(block);
      continue;
    }
    let items: MarkdownPart[] = [];

    for (const part of block.items) {
      if (part.kind !== 'image') { items.push(part); } else {
        if (items.length) { append({ type: 'markdown', items }); }
        items = [];
        append(imageBlock(part));
      }
    }
    if (items.length) { append({ type: 'markdown', items }); }
  }
  flush();

  return { mode: segments ? 'segments' : 'separate', groups: messages } as const;
}

// Evaluate each actual delivery after splitting, not the whole editable bubble.
export function qqCombination(group: ReplyBlock[]) {
  const rows = group.flatMap(b => (b.type === 'buttons' ? buttonRows(b) : []));
  const formatted = group.some(b => b.type === 'markdown');

  if (rows.length > 5 || rows.some(row => row.items.length > 5)) { return { error: '按钮组合计最多 5 行，每行最多 5 个按钮' }; }
  if (formatted && group.some(b => b.type === 'audio' || b.type === 'video' || b.type === 'attachment')) { return { error: '请将音频、视频或文件和 Markdown 正文分到不同气泡' }; }

  return { promote: formatted && group.some(b => b.type === 'image' || b.type === 'canvas') };
}

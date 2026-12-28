import { buttonRows, markdownParts, markdownLimit } from '../../../../packages/alemonjs/src/application/runtime/console/bubbles';
import type { ReplyBlock, MarkdownPart } from '@/api/console';

export type Container = Extract<ReplyBlock, { type: 'buttons' | 'select' | 'markdown' }>;
export type Slot = { group: number; index: number; row?: number };
export type Child = { container: Container['type']; from?: Slot; part?: MarkdownPart };

type Buttons = Extract<Container, { type: 'buttons' }>;
export function rowOf(block: Buttons, index: number) {
  return buttonRows(block).findIndex(({ start, items }) => index >= start && index < start + items.length);
}
export function withRows(group: Buttons, sizes: number[]): Buttons {
  return { ...group, rowSizes: sizes.length > 1 ? sizes : undefined };
}
export function accepts(block: ReplyBlock, group: number, child: Child, row?: number) {
  if (block.type !== child.container) return false;
  if (block.type === 'markdown') return child.from?.group === group || markdownParts(block).length < markdownLimit;
  if (block.type === 'select') return child.from?.group === group || block.items.length < 25;
  const original = child.from?.group === group ? rowOf(block, child.from.index) : -1;
  return buttonRows(block).some(({ items }, r) => (row === undefined || row === r) && (items.length < 5 || r === original));
}

// Only children of like containers may move between them. One immutable update
// keeps both sides of the move together in undo history.
export function placeChild(blocks: ReplyBlock[], child: Child, to?: Slot) {
  const from = child.from;
  const source = from && blocks[from.group];
  const target = to && blocks[to.group];
  if (from && (!source || source.type !== child.container || !(source.type === 'markdown' ? markdownParts(source) : source.items)[from.index])) return;
  if (to && (!target || !accepts(target, to.group, child, to.row))) return;
  const next = blocks.slice();
  const index = to ? to.index - Number(from?.group === to.group && from.index < to.index) : 0;
  const original = source?.type === 'buttons' && from ? rowOf(source, from.index) : 0;
  const dest = to?.row ?? original;
  if (from && to && from.group === to.group && from.index === index && original === dest) return;
  if (child.container === 'markdown') {
    const part = source?.type === 'markdown' && from ? markdownParts(source)[from.index] : child.part;
    if (!part) return;
    if (source?.type === 'markdown' && from) next[from.group] = { type: 'markdown', items: markdownParts(source).filter((_, i) => i !== from.index) };
    if (to) {
      const group = next[to.group];
      if (group.type !== 'markdown') return;
      const items = markdownParts(group).slice();
      items.splice(index, 0, part);
      next[to.group] = { type: 'markdown', items };
    }
  } else if (child.container === 'buttons') {
    const item = source?.type === 'buttons' && from ? source.items[from.index] : { label: '', kind: 'command' as const, value: '' };
    if (source?.type === 'buttons' && from) {
      const sizes = buttonRows(source).map(row => row.items.length);
      sizes[original]--;
      next[from.group] = withRows({ ...source, items: source.items.filter((_, i) => i !== from.index) }, sizes);
    }
    if (to) {
      const group = next[to.group];
      if (group.type !== 'buttons') return;
      const sizes = buttonRows(group).map(row => row.items.length);
      if (sizes[dest] === undefined || sizes[dest] >= 5) return;
      sizes[dest]++;
      const items = group.items.slice();
      items.splice(index, 0, item);
      next[to.group] = withRows({ ...group, items }, sizes);
    }
  } else {
    const item = source?.type === 'select' && from ? source.items[from.index] : { label: '', value: '' };
    if (source?.type === 'select' && from) next[from.group] = { ...source, items: source.items.filter((_, i) => i !== from.index) };
    if (to) {
      const group = next[to.group];
      if (group.type !== 'select') return;
      const items = group.items.slice();
      items.splice(index, 0, item);
      next[to.group] = { ...group, items };
    }
  }
  return { next, index };
}

export function childSlot(root: HTMLElement, x: number, y: number): Slot | undefined {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-container]'))) {
    const group = Number(el.dataset.container);
    const r = el.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    const rows = Array.from(el.querySelectorAll<HTMLElement>('[data-row]'));
    const row = rows.findIndex((line, k) => k === rows.length - 1 || y <= line.getBoundingClientRect().bottom);
    if (row < 0) return;
    const line = rows[row];
    const start = Number(line.dataset.start);
    const children = Array.from(line.querySelectorAll<HTMLElement>('[data-child]'));
    for (const [index, element] of children.entries()) {
      const rect = element.getBoundingClientRect();
      if (y < rect.top || (y <= rect.bottom && x < rect.left + rect.width / 2)) return { group, index: start + index, row };
    }
    return { group, index: start + children.length, row };
  }
}

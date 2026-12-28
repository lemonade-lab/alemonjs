import { useLayoutEffect, useRef } from 'preact/hooks';
import type { ReplyBlock } from '@/api/console';

export const columns = 12;
export const wholeRow = (kind: ReplyBlock['type']) => kind !== 'text' && kind !== 'mention' && kind !== 'link';

// Measure the rendered font (including resolved variables) and the natural height
// of media. Spans belong to the editor only; Format receives the ordered blocks.
export function useFormatGrid() {
  const board = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = board.current;
    if (!root) return;
    const items = Array.from(root.querySelectorAll<HTMLElement>('[data-kind]'));
    const measure = () => {
      const width = root.clientWidth;
      if (!width) return;
      const cell = width / columns;
      root.style.setProperty('--cell', cell + 'px');
      root.style.setProperty('--line', Math.max(0, width - 20) + 'px');
      for (const el of items) {
        const content = el.firstElementChild as HTMLElement;
        if (!content) continue;
        const wide = wholeRow(el.dataset.kind as ReplyBlock['type']);
        const span = wide ? columns : Math.min(columns, Math.max(1, Math.ceil((content.offsetWidth + 20) / cell)));
        const rows = Math.max(1, Math.ceil((content.offsetHeight + 12) / cell));
        el.style.gridColumn = 'span ' + span;
        el.style.gridRow = 'span ' + rows;
      }
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    for (const el of items) if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  });
  // A drag preview changes the grid's placement. Hit-test against the original
  // positions so the gap stays put while the pointer is stationary.
  const origin = useRef<DOMRect[]>([]);
  function capture() {
    const root = board.current;
    if (!root) return;
    const bounds = root.getBoundingClientRect();
    origin.current = Array.from(root.querySelectorAll<HTMLElement>('[data-kind]'), el => {
      const box = el.getBoundingClientRect();
      return new DOMRect(box.left - bounds.left, box.top - bounds.top, box.width, box.height);
    });
  }
  function position(x: number, y: number) {
    const root = board.current;
    if (!root) return 0;
    const rect = root.getBoundingClientRect();
    const left = x - rect.left,
      top = y - rect.top;
    for (const [index, box] of origin.current.entries()) {
      if (top < box.top) return index;
      if (top > box.bottom) continue;
      if (box.width >= rect.width * 0.99) return index + Number(top > box.top + box.height / 2);
      if (left < box.left + box.width / 2) return index;
    }
    return origin.current.length;
  }
  return { board, capture, position };
}

import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Ellipsis, Check } from 'lucide-preact';
import { Button } from './button';
import { nextIndex } from './collection-navigation';

export type MenuAction = { label: string; onSelect: () => unknown; danger?: boolean; disabled?: boolean; checked?: boolean };

export function DropdownMenu({ label, items, disabled }: { label: string; items: MenuAction[]; disabled?: boolean }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [start, open] = useState<'first' | 'last'>();
  const id = useId();
  const visible = !!start && !disabled;
  const buttons = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? []);
  function close(restore = false) {
    if (restore) trigger.current?.focus({ preventScroll: true });
    open(undefined);
  }
  useLayoutEffect(() => {
    if (!visible) {
      if (disabled) open(undefined);
      return;
    }
    const anchor = trigger.current;
    const panel = menu.current;
    if (!anchor || !panel) return;
    // Keep the menu in the current dialog's focus scope. A popover also escapes
    // clipping by scroll containers. Older browsers use the same fixed panel.
    panel.showPopover?.();
    const position = () => {
      const box = anchor.getBoundingClientRect();
      const scope = anchor.closest('dialog')?.getBoundingClientRect();
      if (box.bottom < (scope?.top ?? 0) || box.top > (scope?.bottom ?? innerHeight)) {
        close();
        return;
      }
      const above = box.top - 12;
      const below = innerHeight - box.bottom - 12;
      const flip = below < panel.scrollHeight && above > below;
      panel.style.maxHeight = Math.max(0, flip ? above : below) + 'px';
      panel.style.left = Math.max(8, Math.min(box.right, innerWidth - 8) - panel.offsetWidth) + 'px';
      panel.style.top = (flip ? box.top - panel.offsetHeight - 4 : box.bottom + 4) + 'px';
    };
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!panel.contains(target) && !anchor.contains(target)) close();
    };
    position();
    const entries = buttons();
    (entries[start === 'last' ? entries.length - 1 : 0] ?? panel).focus({ preventScroll: true });
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    window.addEventListener('scroll', position, true);
    window.addEventListener('resize', position);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('scroll', position, true);
      window.removeEventListener('resize', position);
    };
  }, [visible]);
  return (
    <>
      <Button
        ref={trigger}
        size='icon'
        aria-label={label}
        aria-haspopup='menu'
        aria-expanded={visible}
        aria-controls={visible ? id : undefined}
        disabled={disabled}
        onClick={() => open(visible ? undefined : 'first')}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            open(e.key === 'ArrowUp' ? 'last' : 'first');
          }
        }}
      >
        <Ellipsis aria-hidden='true' />
      </Button>
      {visible && (
        <div
          ref={menu}
          id={id}
          popover='manual'
          role='menu'
          aria-label={label}
          tabIndex={-1}
          className='fixed inset-auto z-50 m-0 min-w-[9rem] max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg border border-solid border-border bg-card p-1 text-card-foreground'
          onKeyDown={e => {
            if (e.isComposing) return;
            if (e.key === 'Escape' || e.key === 'Tab') {
              e.preventDefault();
              e.stopPropagation();
              const anchor = trigger.current;
              if (!anchor) return close();
              if (e.key === 'Escape') {
                close(true);
                return;
              }
              // Removing the menu during native Tab navigation can strand focus on body.
              const root = anchor.closest('dialog') ?? document.body;
              const stops = Array.from(root.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,summary,[tabindex]')).filter(
                el =>
                  el.tabIndex >= 0 &&
                  !el.matches(':disabled') &&
                  !el.closest('[inert]') &&
                  el.getClientRects().length > 0 &&
                  getComputedStyle(el).visibility !== 'hidden'
              );
              const index = stops.indexOf(anchor);
              const target = stops[(index + (e.shiftKey ? -1 : 1) + stops.length) % stops.length];
              close();
              (target ?? anchor).focus();
              return;
            }
            const entries = buttons();
            if (!entries.length) return;
            const index = entries.indexOf(document.activeElement as HTMLButtonElement);
            let next = nextIndex(e.key, index, entries.length);
            if (next === undefined && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey) {
              next = entries.findIndex(item => item.textContent?.trim().toLowerCase().startsWith(e.key.toLowerCase()));
            }
            if (next !== undefined && next >= 0) {
              e.preventDefault();
              entries[next].focus();
            }
          }}
        >
          {items.map(item => (
            <button
              key={item.label}
              type='button'
              tabIndex={-1}
              role='menuitem'
              disabled={item.disabled}
              className={
                'flex w-full items-center justify-start gap-2 rounded-md border-0 bg-transparent px-3 py-2 text-left text-sm outline-none focus-visible:bg-[var(--row-hover)] disabled:opacity-50 ' +
                (item.danger ? 'action-danger text-destructive-foreground' : 'text-card-foreground')
              }
              onClick={() => {
                close(true);
                void item.onSelect();
              }}
            >
              {item.label}
              {item.checked && <Check size={16} aria-hidden='true' />}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

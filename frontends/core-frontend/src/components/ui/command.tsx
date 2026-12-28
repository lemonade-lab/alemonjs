import type { ComponentChildren } from 'preact';
import { useEffect, useId, useLayoutEffect, useState } from 'preact/hooks';
import { Kbd } from './kbd';
import { Separator } from './separator';
import { Search, X } from 'lucide-preact';
import { Button } from './button';
import { DialogSurface } from './dialog';

type Page = { label: string; group: string; icon: ComponentChildren; id: number };
export function CommandMenu({ items, select }: { items: Page[]; select: (value: number) => void }) {
  const [open, show] = useState(false);
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !e.isComposing && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        show(true);
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, []);
  return (
    <>
      <Button aria-label='搜索页面' aria-haspopup='dialog' aria-keyshortcuts='Control+k Meta+k' className='page-search' onClick={() => show(true)}>
        <Search aria-hidden='true' />
        <span>搜索页面</span>
        <Kbd>{/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+'}K</Kbd>
      </Button>
      {open && <CommandDialog items={items} close={() => show(false)} select={select} />}
    </>
  );
}

function CommandDialog({ items, close, select }: { items: Page[]; select: (value: number) => void; close: () => void }) {
  const id = useId();
  const [query, search] = useState(''),
    [index, move] = useState(0);
  const results = items.filter(x => (x.group + x.label).includes(query.trim()));
  const active = results[index] ? id + '-' + results[index].id : undefined;
  useLayoutEffect(() => {
    if (active) document.getElementById(active)?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  function choose(item: Page) {
    close();
    select(item.id);
  }
  return (
    <DialogSurface
      className='w-full max-w-lg overflow-hidden rounded-xl border border-solid border-border bg-card p-2 shadow-lg'
      aria-label='搜索页面'
      close={close}
    >
      <div className='flex items-center gap-2 px-2'>
        <Search size={18} className='shrink-0 text-muted-foreground' aria-hidden='true' />
        <input
          role='combobox'
          aria-label='搜索页面'
          aria-expanded='true'
          aria-autocomplete='list'
          aria-controls={id}
          aria-activedescendant={active}
          className='h-10 min-w-0 flex-1 border-0 bg-transparent px-1 text-base outline-none focus-visible:outline-none'
          placeholder='搜索页面或分组'
          value={query}
          onInput={e => {
            move(0);
            search(e.currentTarget.value);
          }}
          onKeyDown={e => {
            if (!results.length || e.isComposing) return;
            if (!query && (e.key === 'Home' || e.key === 'End')) {
              e.preventDefault();
              move(e.key === 'Home' ? 0 : results.length - 1);
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              move((index + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length);
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              choose(results[index]);
            }
          }}
        />
        <Button size='icon' variant='ghost' aria-label='关闭' onClick={close}>
          <X aria-hidden='true' />
        </Button>
      </div>
      <Separator />
      <div id={id} role='listbox' aria-label='控制台页面' className='max-h-[min(50dvh,360px)] overflow-y-auto overflow-x-hidden'>
        {results.map((item, i) => (
          <div
            key={item.id}
            role='option'
            aria-selected={i === index}
            id={id + '-' + item.id}
            className='flex cursor-pointer select-none items-center gap-3 rounded-md px-3 py-2.5 text-sm aria-selected:bg-accent aria-selected:text-accent-foreground'
            onMouseMove={() => move(i)}
            onClick={() => choose(item)}
          >
            {item.icon}
            {item.label}
            <small className='ml-auto'>{item.group}</small>
          </div>
        ))}
      </div>
      {!results.length && (
        <p role='status' className='py-6 text-center'>
          没有匹配的页面
        </p>
      )}
      <div className='flex items-center justify-between gap-2 p-2 text-xs text-muted-foreground'>
        <span role='status'>{results.length} 个页面</span>
        <span className='hidden items-center gap-1 sm:inline-flex'>
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd>选择　<Kbd>Enter</Kbd>打开　<Kbd>Esc</Kbd>关闭
        </span>
      </div>
    </DialogSurface>
  );
}

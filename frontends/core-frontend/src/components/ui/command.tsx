import { LazyDialog } from './lazy-dialog';
import { createPortal, lazy } from 'preact/compat';
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Kbd } from './kbd';
import { Button } from './button';
const CommandDialog = lazy(() => import('./command-dialog'));
export type Page = { label: string; group: string; description?: string; icon: ComponentChildren; id: number };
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
        <Kbd>{/Mac/.test(navigator.platform) ? '⌘ ' : 'Ctrl+'}K</Kbd>
      </Button>
      {open &&
        createPortal(
          <LazyDialog name='页面搜索' close={() => show(false)}>
            <CommandDialog items={items} close={() => show(false)} select={select} />
          </LazyDialog>,
          document.body
        )}
    </>
  );
}

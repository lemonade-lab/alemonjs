import type { ComponentChildren } from 'preact';
import { useEffect, useState, useRef } from 'preact/hooks';
import { Menu, PanelLeftClose, PanelLeftOpen } from 'lucide-preact';
import { Button } from './button';
import { Sheet } from './sheet';

type Entry = { id: number; group: string; label: string; icon: ComponentChildren };
type Props = {
  items: Entry[];
  current: number;
  select: (id: number) => void;
  mobileOpen: boolean;
  onMobileChange: (open: boolean) => void;
  header: ComponentChildren;
  footer: ComponentChildren;
};
const key = 'alemon.console.sidebar';
export function Sidebar({ items, current, select, mobileOpen, onMobileChange, header, footer }: Props) {
  const [compact, setCompact] = useState(() => {
    try {
      return localStorage.getItem(key) === 'icon';
    } catch {
      return false;
    }
  });
  const drawer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!mobileOpen) return;
    const currentLink = drawer.current?.querySelector<HTMLElement>('[aria-current="page"]');
    currentLink?.focus({ preventScroll: true });
    currentLink?.scrollIntoView({ block: 'center' });
    const desktop = matchMedia('(min-width:961px)');
    const close = () => {
      if (desktop.matches) onMobileChange(false);
    };
    desktop.addEventListener('change', close);
    return () => desktop.removeEventListener('change', close);
  }, [mobileOpen, onMobileChange]);
  function toggle() {
    setCompact(!compact);
    try {
      localStorage.setItem(key, compact ? 'expanded' : 'icon');
    } catch {
      /* Session only when storage is unavailable. */
    }
  }
  const title = compact ? '展开侧栏' : '收起侧栏';
  const links = (
    <div data-slot='sidebar-content' className='links'>
      {Array.from(new Set(items.map(item => item.group))).map(group => (
        <section key={group} aria-label={group} data-slot='sidebar-group'>
          <small aria-hidden='true'>{group}</small>
          {items
            .filter(item => item.group === group)
            .map(item => (
              <Button
                variant='ghost'
                key={item.id}
                title={compact ? item.label : undefined}
                aria-label={item.label}
                aria-current={current === item.id ? 'page' : undefined}
                onClick={() => select(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
              </Button>
            ))}
        </section>
      ))}
    </div>
  );
  return (
    <>
      <nav aria-label='控制台' data-slot='sidebar' data-state={compact ? 'collapsed' : 'expanded'}>
        <div data-slot='sidebar-header'>
          {header}
          <Button className='sidebar-trigger' size='icon' variant='ghost' onClick={toggle} aria-label={title} title={title} aria-expanded={!compact}>
            {compact ? <PanelLeftOpen /> : <PanelLeftClose />}
          </Button>
        </div>
        {links}
        <Button className='menu' aria-haspopup='dialog' aria-expanded={mobileOpen} onClick={() => onMobileChange(true)}>
          <Menu aria-hidden='true' />
          导航
        </Button>
        {footer}
      </nav>
      {mobileOpen && (
        <Sheet side='left' title='导航' close={() => onMobileChange(false)}>
          <div ref={drawer}>{links}</div>
        </Sheet>
      )}
    </>
  );
}

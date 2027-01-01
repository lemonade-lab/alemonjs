import { Button } from '@/components/ui/button';
import { TooltipButton } from '@/components/ui/tooltip';
import { Sun, Moon } from 'lucide-preact';

import { useState, useLayoutEffect } from 'preact/hooks';

const key = 'alemonjs-theme';
const root = document.documentElement;
let initial = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
try {
  const saved = localStorage.getItem(key);
  if (saved === 'light' || saved === 'dark') initial = saved;
} catch {
  // Storage is optional in embedded browsers.
}
root.dataset.theme = initial;

export function watchTheme(set?: (theme: string) => void) {
  const sync = (e: StorageEvent) => {
    if (e.key === key && (e.newValue === 'light' || e.newValue === 'dark')) {
      if (set) set(e.newValue);
      else root.dataset.theme = e.newValue;
    }
  };
  window.addEventListener('storage', sync);
  return () => window.removeEventListener('storage', sync);
}

export function Theme({ menu = false }: { menu?: boolean }) {
  const [theme, set] = useState(root.dataset.theme);
  useLayoutEffect(() => watchTheme(set), []);
  const dark = theme === 'dark';
  const label = dark ? '切换浅色主题' : '切换深色主题';
  const toggle = () => {
    const next = dark ? 'light' : 'dark';
    root.dataset.theme = next;
    set(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      /* Keep the session preference. */
    }
  };
  const icon = dark ? <Sun aria-hidden='true' /> : <Moon aria-hidden='true' />;
  return menu ? (
    <Button variant='ghost' className='menu-action theme' onClick={toggle}>
      {icon}
      {label}
    </Button>
  ) : (
    <TooltipButton label={label} className='theme' onClick={toggle}>
      {icon}
    </TooltipButton>
  );
}

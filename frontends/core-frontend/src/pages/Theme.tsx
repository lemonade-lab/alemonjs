import { TooltipButton } from '@/components/ui/tooltip';
import { Sun, Moon } from 'lucide-preact';

import { useState } from 'preact/hooks';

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

export function Theme() {
  const [theme, set] = useState(root.dataset.theme);
  const dark = theme === 'dark';
  const label = dark ? '切换浅色主题' : '切换深色主题';
  return (
    <TooltipButton
      label={label}
      className='theme'
      onClick={() => {
        const next = dark ? 'light' : 'dark';
        root.dataset.theme = next;
        set(next);
        try {
          localStorage.setItem(key, next);
        } catch {
          /* Keep the session preference. */
        }
      }}
    >
      {dark ? <Sun aria-hidden='true' /> : <Moon aria-hidden='true' />}
    </TooltipButton>
  );
}

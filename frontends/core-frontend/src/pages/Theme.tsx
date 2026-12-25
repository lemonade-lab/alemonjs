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
    <button
      type='button'
      className='theme'
      aria-label={label}
      title={label}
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
      <svg width='17' height='17' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round'>
        <path
          d={
            dark
              ? 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1'
              : 'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z'
          }
        />
      </svg>
    </button>
  );
}

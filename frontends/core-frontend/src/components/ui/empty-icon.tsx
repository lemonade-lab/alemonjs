import { type LucideIcon } from 'lucide-preact';
import type { ComponentChildren } from 'preact';
export function Empty({ children, icon: Icon }: { children: ComponentChildren; icon: LucideIcon }) {
  return (
    <p className='blank'>
      <span className='capicon' aria-hidden='true'>
        <Icon />
      </span>
      {children}
    </p>
  );
}

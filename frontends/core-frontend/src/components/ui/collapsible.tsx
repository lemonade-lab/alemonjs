import type { ComponentChildren, ComponentProps } from 'preact';
import { ChevronDown } from 'lucide-preact';
export function Collapsible({ label, children, ...props }: ComponentProps<'details'> & { label: ComponentChildren }) {
  return (
    <details {...props} data-slot='collapsible'>
      <summary className='flex items-center gap-2 rounded-md font-medium hover:bg-muted'>
        <ChevronDown size={15} className='shrink-0 transition-transform' aria-hidden='true' />
        {label}
      </summary>
      {children}
    </details>
  );
}

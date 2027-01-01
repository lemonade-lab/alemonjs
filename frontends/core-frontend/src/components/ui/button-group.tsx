import './button-group.scss';
import type { ComponentChildren } from 'preact';
export function ButtonGroup({ label, children }: { label: string; children: ComponentChildren }) {
  return (
    <div role='group' aria-label={label} data-slot='button-group' className='inline-flex max-w-full items-stretch'>
      {children}
    </div>
  );
}

import { nextIndex } from './collection-navigation';
import { useId } from 'preact/hooks';
import type { ComponentChildren } from 'preact';

export function Tabs({
  label,
  items,
  value,
  onValueChange,
  children
}: {
  label: string;
  items: string[];
  value: number;
  onValueChange: (index: number) => void;
  children: ComponentChildren;
}) {
  const id = useId();
  return (
    <>
      <div
        role='tablist'
        aria-label={label}
        className='grid grid-cols-2 sm:inline-flex sm:flex-wrap items-center gap-1 rounded-lg bg-muted p-1 text-muted-foreground'
      >
        {items.map((name, i) => (
          <button
            key={name}
            type='button'
            role='tab'
            id={id + '-' + i}
            aria-controls={id}
            aria-selected={value === i}
            tabIndex={value === i ? 0 : -1}
            data-state={value === i ? 'active' : 'inactive'}
            className='inline-flex items-center justify-center whitespace-nowrap rounded-md bg-transparent px-3 py-1.5 text-sm font-medium transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-sm'
            onClick={() => onValueChange(i)}
            onKeyDown={e => {
              const next = nextIndex(e.key, i, items.length);
              if (next === undefined) return;
              e.preventDefault();
              onValueChange(next);
              document.getElementById(id + '-' + next)?.focus();
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <div role='tabpanel' id={id} aria-labelledby={id + '-' + value} tabIndex={0} className='mt-3'>
        {children}
      </div>
    </>
  );
}

import type { ComponentChildren } from 'preact';
export function Kbd({ children }: { children: ComponentChildren }) {
  return (
    <kbd
      data-slot='kbd'
      className='inline-flex h-5 min-w-5 items-center justify-center rounded border border-solid border-border bg-muted px-1 font-sans text-xs text-muted-foreground'
    >
      {children}
    </kbd>
  );
}

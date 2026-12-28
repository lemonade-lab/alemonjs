import type { ComponentProps } from 'preact';
import { cn } from '@/lib/utils';

// Native label, keyboard and form behavior with the shadcn switch track and thumb.
export function Switch({
  checked,
  onCheckedChange,
  className,
  ...props
}: Omit<ComponentProps<'button'>, 'onClick'> & { checked: boolean; onCheckedChange: (value: boolean) => void }) {
  const state = checked ? 'checked' : 'unchecked';
  return (
    <button
      {...props}
      type='button'
      role='switch'
      aria-checked={checked}
      data-state={state}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'inline-flex p-0 justify-start h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-solid border-transparent shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=unchecked]:bg-input',
        className
      )}
    >
      <span
        data-state={state}
        className={cn(
          'pointer-events-none block h-4 w-4 rounded-full bg-white shadow-lg ring-0 transition-transform data-[state=checked]:translate-x-4 data-[state=unchecked]:translate-x-0'
        )}
      />
    </button>
  );
}

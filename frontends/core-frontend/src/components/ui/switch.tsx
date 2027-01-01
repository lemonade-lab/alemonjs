import './switch.scss';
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
      className={cn('toggle-switch', className)}
    >
      <span data-state={state} />
    </button>
  );
}

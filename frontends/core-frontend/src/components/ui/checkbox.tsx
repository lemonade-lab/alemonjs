import { cn } from '@/lib/utils';
import { Check } from 'lucide-preact';
import type { ComponentProps } from 'preact';
export function Checkbox({ className, ...props }: Omit<ComponentProps<'input'>, 'type'>) {
  return (
    <span className='relative inline-flex shrink-0 align-middle'>
      <input
        {...props}
        type='checkbox'
        className={cn(
          'peer m-0 appearance-none rounded border border-solid border-input bg-background p-0 shadow-sm checked:border-primary checked:bg-primary focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
          className
        )}
      />
      <Check
        aria-hidden='true'
        size={15}
        strokeWidth={3}
        className='pointer-events-none absolute inset-0 m-auto hidden text-primary-foreground peer-checked:block'
      />
    </span>
  );
}

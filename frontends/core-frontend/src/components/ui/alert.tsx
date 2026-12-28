import { forwardRef } from 'preact/compat';
import type { ComponentProps } from 'preact';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const alertVariants = cva('w-full rounded-lg border border-solid px-4 py-3 text-sm', {
  variants: {
    variant: {
      default: 'border-border bg-[var(--ok)] text-[var(--good)]',
      warning: 'border-border bg-[var(--err)] text-[var(--bad)] my-3 break-words',
      destructive: 'border-destructive bg-destructive text-destructive-foreground'
    }
  },
  defaultVariants: {
    variant: 'default'
  }
});

const Alert = forwardRef<HTMLDivElement, ComponentProps<'div'> & VariantProps<typeof alertVariants>>(({ className, variant, ...props }, ref) => (
  <div ref={ref} role='alert' className={cn(alertVariants({ variant }), className)} {...props} />
));
Alert.displayName = 'Alert';

export { Alert };

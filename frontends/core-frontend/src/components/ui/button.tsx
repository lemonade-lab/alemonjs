import { forwardRef } from 'preact/compat';
import type { ComponentProps } from 'preact';

import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 max-w-full rounded-md font-medium transition-colors focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'action-primary bg-primary text-primary-foreground',
        destructive: 'action-danger bg-destructive text-destructive-foreground',
        outline: 'action-plain bg-muted',
        secondary: 'action-plain bg-muted',
        selected: 'bg-accent text-primary font-semibold',
        ghost: 'action-plain bg-transparent',
        link: 'action-link bg-transparent text-primary underline-offset-4'
      },
      size: {
        default: 'text-sm min-h-9 px-3 py-1.5',
        sm: 'h-8 rounded-md px-3 text-xs',
        lg: 'text-sm h-10 rounded-md px-8',
        icon: 'text-sm h-9 w-9'
      }
    },
    defaultVariants: {
      variant: 'outline',
      size: 'default'
    }
  }
);

export interface ButtonProps extends ComponentProps<'button'>, VariantProps<typeof buttonVariants> {
  loading?: boolean;
  loadingLabel?: string;
}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, type = 'button', loading, loadingLabel = '处理中…', children, disabled, ...props }, ref) => {
    return (
      <button
        type={type}
        data-slot='button'
        className={cn(buttonVariants({ variant: variant ?? (size === 'icon' ? 'ghost' : 'outline'), size, className }))}
        ref={ref}
        aria-busy={loading || undefined}
        disabled={disabled || loading}
        {...props}
      >
        {loading ? loadingLabel : children}
      </button>
    );
  }
);
Button.displayName = 'Button';

export { Button, buttonVariants };

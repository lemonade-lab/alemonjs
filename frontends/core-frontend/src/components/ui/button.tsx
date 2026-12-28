import { forwardRef } from 'preact/compat';
import type { ComponentProps } from 'preact';

import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 max-w-full rounded-md font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0',
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground shadow hover:brightness-95',
        destructive: 'bg-destructive text-destructive-foreground shadow-sm hover:brightness-95',
        outline: 'border border-solid border-input bg-background shadow-sm hover:bg-accent hover:text-accent-foreground',
        secondary: 'bg-secondary text-secondary-foreground shadow-sm hover:bg-accent',
        selected: 'border border-solid border-transparent bg-[var(--active)] text-[var(--accent)]',
        ghost: 'bg-transparent hover:bg-accent hover:text-accent-foreground',
        link: 'bg-transparent text-primary underline-offset-4 hover:underline'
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

export interface ButtonProps extends ComponentProps<'button'>, VariantProps<typeof buttonVariants> {}

const Button = forwardRef<HTMLButtonElement, ButtonProps>(({ className, variant, size, type = 'button', ...props }, ref) => {
  return <button type={type} data-slot='button' className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />;
});
Button.displayName = 'Button';

export { Button, buttonVariants };

import { forwardRef } from 'preact/compat';
import type { ComponentProps } from 'preact';

import { cn } from '@/lib/utils';

const Card = forwardRef<HTMLElement, ComponentProps<'section'> & { as?: 'aside' | 'section' }>(({ as: Tag = 'section', className, ...props }, ref) => (
  <Tag ref={ref} className={cn('card rounded-xl border border-solid border-border bg-card text-card-foreground shadow-sm', className)} {...props} />
));
Card.displayName = 'Card';

export { Card };

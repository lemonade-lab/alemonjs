import type { ComponentProps } from 'preact';
import { cn } from '@/lib/utils';

export function Item({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot='item' className={cn('flex min-w-0 flex-wrap items-center gap-3', className)} {...props} />;
}
export function ItemContent({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot='item-content' className={cn('min-w-0 [overflow-wrap:anywhere]', className)} {...props} />;
}
export function ItemActions({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot='item-actions' className={cn('actions min-w-0 max-w-full', className)} {...props} />;
}

import { Spinner } from './spinner';
import { cn } from '@/lib/utils';
export function Skeleton({ className }: { className?: string }) {
  return <div aria-hidden='true' className={cn('motion-safe:animate-pulse rounded-md bg-muted', className)} />;
}
export function Loading({ children }: { children: string }) {
  return (
    <div role='status' className='my-3 grid gap-2'>
      <small className='inline-flex items-center gap-2'>
        <Spinner />
        {children}
      </small>
      <Skeleton className='h-3 w-full' />
      <Skeleton className='h-3 w-2/3' />
    </div>
  );
}

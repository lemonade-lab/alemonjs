import { ChevronLeft, ChevronRight } from 'lucide-preact';
import { Button } from './button';

export function Pagination({
  page,
  pages,
  onChange,
  start
}: {
  start?: { current: HTMLElement | null };
  page: number;
  pages: number;
  onChange: (index: number) => void;
}) {
  function go(index: number) {
    onChange(index);
    start?.current?.focus({ preventScroll: true });
    start?.current?.scrollIntoView({ block: 'start' });
  }
  if (pages <= 1) return null;
  return (
    <div role='navigation' aria-label='分页' className='mx-auto mt-5 flex w-full items-center justify-center gap-2'>
      <Button size='sm' disabled={!page} onClick={() => go(page - 1)}>
        <ChevronLeft aria-hidden='true' />
        上一页
      </Button>
      <span aria-live='polite' className='text-sm text-muted-foreground'>
        {page + 1} / {pages}
      </span>
      <Button size='sm' disabled={page >= pages - 1} onClick={() => go(page + 1)}>
        下一页
        <ChevronRight aria-hidden='true' />
      </Button>
    </div>
  );
}

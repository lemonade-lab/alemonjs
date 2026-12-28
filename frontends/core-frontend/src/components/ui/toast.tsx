import { useEffect, useState } from 'preact/hooks';
import { Check, X } from 'lucide-preact';
import { Button } from './button';

export type Notice = { id: number; message: string };
export function Toast({ notice, dismiss }: { notice: Notice; dismiss: (id: number) => void }) {
  const [paused, pause] = useState(false);
  useEffect(() => {
    if (paused) return;
    const timer = setTimeout(() => dismiss(notice.id), 3200);
    return () => clearTimeout(timer);
  }, [notice, paused, dismiss]);
  return (
    <div
      role='status'
      onMouseEnter={() => pause(true)}
      onMouseLeave={() => pause(false)}
      onFocus={() => pause(true)}
      onBlur={() => pause(false)}
      className='flex items-center gap-2 rounded-lg border border-solid border-border bg-card p-2 pl-4 text-sm text-card-foreground shadow-lg'
    >
      <Check size={16} aria-hidden='true' className='shrink-0 text-[var(--good)]' />
      <span className='flex-1'>{notice.message}</span>
      <Button className='pointer-events-auto' variant='ghost' size='icon' aria-label='关闭通知' onClick={() => dismiss(notice.id)}>
        <X aria-hidden='true' />
      </Button>
    </div>
  );
}

import type { ComponentChildren } from 'preact';
import { X } from 'lucide-preact';
import { Button } from './button';
import { DialogSurface } from './dialog';

export function Sheet({ title, close, children, side = 'right' }: { title: string; close: () => void; children: ComponentChildren; side?: 'left' | 'right' }) {
  return (
    <DialogSurface aria-label={title} close={close} className={'sheet sheet-' + side + ' fixed inset-y-0 border-0 bg-card text-card-foreground shadow-lg'}>
      <div className='row sticky top-0 z-10 bg-card py-3'>
        <h2>{title}</h2>
        <Button aria-label='关闭' variant='ghost' size='icon' onClick={close}>
          <X aria-hidden='true' />
        </Button>
      </div>
      {children}
    </DialogSurface>
  );
}

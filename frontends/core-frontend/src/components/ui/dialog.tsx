import type { ComponentChildren, ComponentProps } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { X } from 'lucide-preact';
import { Button } from './button';

type DialogSurfaceProps = Omit<ComponentProps<'dialog'>, 'onCancel' | 'open' | 'ref'> & { close: () => void };
export function DialogSurface({ close, ...props }: DialogSurfaceProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      {...props}
      ref={ref}
      onCancel={e => {
        e.preventDefault();
        close();
      }}
    />
  );
}
export function DialogContent({ title, close, children, locked = false }: { locked?: boolean; title: string; close: () => void; children: ComponentChildren }) {
  return (
    <DialogSurface
      className='dialog border border-solid border-border rounded-xl bg-card text-card-foreground shadow-lg'
      aria-label={title}
      close={() => !locked && close()}
    >
      <div className='row'>
        <h2>{title}</h2>
        <Button disabled={locked} type='button' variant='ghost' size='icon' aria-label='关闭' onClick={close}>
          <X aria-hidden='true' />
        </Button>
      </div>
      {children}
    </DialogSurface>
  );
}

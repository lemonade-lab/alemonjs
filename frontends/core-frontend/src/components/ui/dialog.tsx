import type { ComponentChildren, ComponentProps } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { X, type LucideIcon, Settings2 } from 'lucide-preact';
import { Button } from './button';

type DialogSurfaceProps = Omit<ComponentProps<'dialog'>, 'onCancel' | 'open' | 'ref'> & { close: () => void };
export function DialogSurface({ close, ...props }: DialogSurfaceProps) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.showModal();
    if (el.classList.contains('dialog')) {
      el.querySelector<HTMLElement>('input:not([disabled]):not([type=hidden]), select:not([disabled]),textarea:not([disabled])')?.focus({
        preventScroll: true
      });
    }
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
export function DialogContent({
  title,
  close,
  children,
  locked = false,
  icon: Icon = Settings2,
  dismissOutside
}: {
  icon?: LucideIcon;
  dismissOutside?: boolean;
  locked?: boolean;
  title: string;
  close: () => void;
  children: ComponentChildren;
}) {
  return (
    <DialogSurface
      className='dialog border border-solid border-border rounded-xl bg-card text-card-foreground'
      aria-label={title}
      onClick={event => {
        if (!locked && dismissOutside && event.target === event.currentTarget) {
          const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
          if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) close();
        }
      }}
      close={() => !locked && close()}
    >
      <div className='row'>
        <h2>
          <span aria-hidden='true' className='capicon'>
            <Icon />
          </span>
          {title}
        </h2>
        <Button disabled={locked} type='button' variant='ghost' size='icon' aria-label='关闭' onClick={close}>
          <X aria-hidden='true' />
        </Button>
      </div>
      {children}
    </DialogSurface>
  );
}

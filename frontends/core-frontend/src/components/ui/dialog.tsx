import type { ComponentChildren, ComponentProps } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { X, CircleUser, Bell, KeyRound, Settings } from 'lucide-preact';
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
export function DialogContent({ title, close, children, locked = false }: { locked?: boolean; title: string; close: () => void; children: ComponentChildren }) {
  const Icon = title === '账户与安全' ? CircleUser : title.includes('推送') ? Bell : title.includes('密码') ? KeyRound : Settings;
  return (
    <DialogSurface
      className='dialog border border-solid border-border rounded-xl bg-card text-card-foreground shadow-lg'
      aria-label={title}
      onClick={event => {
        if (!locked && title === '账户与安全' && event.target === event.currentTarget) {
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

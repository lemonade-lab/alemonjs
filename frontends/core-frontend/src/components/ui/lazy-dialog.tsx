import type { ComponentChildren } from 'preact';
import { Suspense } from 'preact/compat';
import { useErrorBoundary } from 'preact/hooks';
import { DialogSurface } from './dialog';
import { Button } from './button';

export function LazyDialog({ children, close, name }: { children: ComponentChildren; close: () => void; name: string }) {
  const [error] = useErrorBoundary();
  if (error)
    return (
      <DialogSurface className='dialog' aria-label={name} close={close}>
        <p role='alert'>{name}加载失败，请检查网络，保存当前工作后刷新页面。</p>
        <Button onClick={close}>关闭</Button>
      </DialogSurface>
    );
  return <Suspense fallback={<p role='status'>正在加载{name}…</p>}>{children}</Suspense>;
}

import { createPortal } from 'preact/compat';
import { Spinner } from '@/components/ui/spinner';
import { DialogContent } from '@/components/ui/dialog';
import { createContext, type ComponentChildren } from 'preact';
import { useContext, useState, useLayoutEffect } from 'preact/hooks';
import type { State } from '@/api/console';

export const ConsoleContext = createContext<{
  feedback: ComponentChildren;
  state: State;
  token: string;
  busy: boolean;
  save: (action: string, body: unknown) => Promise<State | undefined>;
} | null>(null);
export function useConsole() {
  const context = useContext(ConsoleContext);
  if (!context) throw new Error('控制台组件缺少 ConsoleContext');
  return context;
}
// Native fieldset semantics cover nested inputs, buttons and selects without changing layout.
export function SavingFields({ children }: { children: ComponentChildren }) {
  const { busy } = useConsole();
  return (
    <>
      {busy && (
        <div role='status' className='flex items-center gap-2 text-sm text-muted-foreground py-2'>
          <Spinner />
          正在保存，请稍候…
        </div>
      )}
      <fieldset className='saving-fields contents' disabled={busy} aria-busy={busy}>
        {children}
      </fieldset>
    </>
  );
}
export function Dialog({ title, close, children }: { title: string; close: () => void; children: ComponentChildren }) {
  const { feedback, busy } = useConsole();
  return (
    <DialogContent title={title} close={close} locked={busy}>
      <SavingFields>{children}</SavingFields>
      {feedback}
    </DialogContent>
  );
}

// Only the operations page has a desktop action slot. All other forms keep their own footer.
export function EditorActions({ children }: { children: ComponentChildren }) {
  const { busy } = useConsole();
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const desktop = matchMedia('(min-width:961px)');
    const update = () => setTarget(desktop.matches ? document.getElementById('editor-actions') : null);
    update();
    desktop.addEventListener('change', update);
    return () => desktop.removeEventListener('change', update);
  }, []);
  const actions = (
    <fieldset className='editor-actions' disabled={busy}>
      {children}
    </fieldset>
  );
  return target ? createPortal(actions, target) : <div className='saveBar editor-footer'>{actions}</div>;
}

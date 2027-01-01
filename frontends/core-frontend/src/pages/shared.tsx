import type { LucideIcon } from 'lucide-preact';
import { Button } from '@/components/ui/button';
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
        <div role='status' className='fixed bottom-4 right-4 z-50 flex items-center gap-2 rounded-md bg-card p-2 text-sm'>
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
export function Dialog({
  title,
  close,
  children,
  icon,
  dismissOutside,
  locked
}: {
  icon?: LucideIcon;
  dismissOutside?: boolean;
  locked?: boolean;
  title: string;
  close: () => void;
  children: ComponentChildren;
}) {
  const { feedback, busy } = useConsole();
  return (
    <DialogContent icon={icon} dismissOutside={dismissOutside} title={title} close={close} locked={busy || locked}>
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

export function Task({ title, children, disabled }: { title: string; children: ComponentChildren; disabled?: boolean }) {
  const [open, set] = useState(false);
  return (
    <>
      <Button disabled={disabled} aria-haspopup='dialog' onClick={() => set(true)}>
        {title}
      </Button>
      {open && (
        <Dialog title={title} close={() => set(false)}>
          <div className='task-body'>{children}</div>
        </Dialog>
      )}
    </>
  );
}

export function Sections({ names, children }: { names: string[]; children: ComponentChildren[] }) {
  const [index, set] = useState(0);
  return (
    <>
      <div className='sections' role='group' aria-label='切换内容'>
        {names.map((name, i) => (
          <Button key={name} variant={index === i ? 'selected' : 'ghost'} aria-pressed={index === i} onClick={() => set(i)}>
            {name}
          </Button>
        ))}
      </div>
      <div key={index} className='section-view'>
        {children[index]}
      </div>
    </>
  );
}

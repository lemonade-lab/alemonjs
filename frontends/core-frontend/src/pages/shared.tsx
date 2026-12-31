import { Spinner } from '@/components/ui/spinner';
import { DialogContent } from '@/components/ui/dialog';
import { createContext, type ComponentChildren } from 'preact';
import { useContext } from 'preact/hooks';
import type { State } from '@/api/console';

export const ConsoleContext = createContext<{
  feedback: ComponentChildren;
  state: State;
  token: string;
  busy: boolean;
  save: (action: string, body: unknown) => Promise<State | undefined>;
}>(null!);
export const useConsole = () => useContext(ConsoleContext);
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

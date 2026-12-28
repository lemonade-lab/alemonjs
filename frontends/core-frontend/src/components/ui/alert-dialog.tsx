import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { AlertTriangle, Info } from 'lucide-preact';
import { Button } from './button';
import { DialogSurface } from './dialog';

type Options = { title: string; description: string; action?: string; destructive?: boolean };
type Ask = (options: Options) => Promise<boolean>;
const Confirmation = createContext<Ask>(null!);
export const useConfirm = () => useContext(Confirmation);

function AlertDialog({ options, finish }: { options: Options; finish: (accepted: boolean) => void }) {
  const Icon = options.destructive ? AlertTriangle : Info;
  return (
    <DialogSurface
      role='alertdialog'
      aria-labelledby='confirm-title'
      aria-describedby='confirm-description'
      className='w-full max-w-md rounded-xl border border-solid border-border bg-card p-6 text-card-foreground shadow-lg'
      close={() => finish(false)}
    >
      <div className='flex items-center gap-2'>
        <Icon className={options.destructive ? 'text-destructive-foreground' : 'text-primary'} size={20} aria-hidden='true' />
        <h2 id='confirm-title'>{options.title}</h2>
      </div>
      <p id='confirm-description' className='mt-3 max-h-[50dvh] overflow-y-auto break-words whitespace-pre-line text-sm text-muted-foreground'>
        {options.description}
      </p>
      <div className='mt-6 flex flex-wrap justify-end gap-2'>
        {options.action && <Button onClick={() => finish(false)}>取消</Button>}
        <Button variant={options.destructive ? 'destructive' : 'default'} onClick={() => finish(true)}>
          {options.action ?? '知道了'}
        </Button>
      </div>
    </DialogSurface>
  );
}

export function AlertDialogProvider({ children }: { children: ComponentChildren }) {
  const [options, set] = useState<Options>();
  const pending = useRef<(accepted: boolean) => void>();
  const ask: Ask = next =>
    new Promise(resolve => {
      if (pending.current) {
        resolve(false);
        return;
      }
      pending.current = resolve;
      set(next);
    });
  useEffect(() => () => pending.current?.(false), []);
  function finish(value: boolean) {
    const resolve = pending.current;
    pending.current = undefined;
    set(undefined);
    resolve?.(value);
  }
  return (
    <Confirmation.Provider value={ask}>
      {children}
      {options && <AlertDialog options={options} finish={finish} />}
    </Confirmation.Provider>
  );
}

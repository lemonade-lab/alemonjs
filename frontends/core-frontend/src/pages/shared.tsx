import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { resolveAPIUrl } from '@/api/runtime';
import type { State } from '@/api/console';

export const ConsoleContext = createContext<{
  feedback: ComponentChildren;
  state: State;
  token: string;
  busy: boolean;
  save: (action: string, body: unknown) => Promise<State | undefined>;
}>(null!);
export const useConsole = () => useContext(ConsoleContext);
export function useModal() {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return ref;
}
export function Dialog({ title, close, children }: { title: string; close: () => void; children: ComponentChildren }) {
  const ref = useModal();
  const { feedback } = useConsole();
  return (
    <dialog
      ref={ref}
      className='dialog'
      aria-label={title}
      onCancel={e => {
        e.preventDefault();
        close();
      }}
    >
      <div className='row'>
        <h2>{title}</h2>
        <button aria-label='关闭' onClick={close}>
          ×
        </button>
      </div>
      {children}
      {feedback}
    </dialog>
  );
}
export function Picture({ id }: { id: string }) {
  const { token } = useConsole();
  const [src, set] = useState('');
  const local = /^[a-f0-9]{64}\./.test(id);
  useEffect(() => {
    if (!local) return;
    const controller = new AbortController();
    let url = '';
    set('');
    fetch(resolveAPIUrl('api/console/assets/' + id), { headers: { Authorization: 'Bearer ' + token }, signal: controller.signal })
      .then(res => {
        if (!res.ok) throw Error();
        return res.blob();
      })
      .then(blob => {
        if (!controller.signal.aborted) {
          url = URL.createObjectURL(blob);
          set(url);
        }
      })
      .catch(() => {});
    return () => {
      controller.abort();
      URL.revokeObjectURL(url);
    };
  }, [id, local, token]);
  const source = local ? src : /^https?:\/\//i.test(id) ? id : '';
  return source ? <img src={source} loading='lazy' referrerPolicy='no-referrer' alt='图片预览' /> : null;
}
export function Upload({ choose }: { choose?: (id: string) => void }) {
  const { busy, save } = useConsole();
  return (
    <label className='button upload'>
      ↑ 上传图片
      <input
        type='file'
        accept='image/png,image/jpeg,image/webp,image/gif'
        disabled={busy}
        onChange={async e => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (!file) return;
          if (file.size > 5242880) return alert('图片不能超过 5 MB');
          const result = await save('upload', file);
          if (result?.uploaded) choose?.(result.uploaded);
        }}
      />
    </label>
  );
}
export function Gallery({ choose, selected }: { choose?: (id: string) => void; selected?: string }) {
  const { state } = useConsole();
  const [view, show] = useState('');
  return (
    <div className='gallery'>
      {!!view && (
        <Dialog title='素材预览' close={() => show('')}>
          <div className='large'>
            <Picture id={view} />
            <p>{view}</p>
          </div>
        </Dialog>
      )}
      {state.assets.map(id => (
        <button
          key={id}
          title={choose ? '选择图片' : '查看素材'}
          className={selected === id ? 'selected' : ''}
          onClick={() => (choose ? choose(id) : show(id))}
        >
          <Picture id={id} />
          <small>
            {id.slice(0, 8)}.{id.split('.')[1]}
          </small>
        </button>
      ))}
    </div>
  );
}

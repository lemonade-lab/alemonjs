import { Spinner } from '@/components/ui/spinner';
import { useConfirm } from '@/components/ui/alert-dialog';
import { DialogContent } from '@/components/ui/dialog';
import { Button, buttonVariants } from '@/components/ui/button';
import { Upload as UploadIcon } from 'lucide-preact';
import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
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
export function Picture({ id, thumbnail = false }: { id: string; thumbnail?: boolean }) {
  return <PreviewImage key={id} id={id} thumbnail={thumbnail} />;
}
function PreviewImage({ id, thumbnail }: { id: string; thumbnail: boolean }) {
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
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
      .catch(() => {
        if (!controller.signal.aborted) fail(true);
      });
    return () => {
      controller.abort();
      URL.revokeObjectURL(url);
    };
  }, [id, local, token, attempt]);
  const source = local ? src : /^https?:\/\//i.test(id) ? id : '';
  if (failed)
    return (
      <span className='warn' role='status'>
        无法读取图片
        {!thumbnail && (
          <Button
            size='sm'
            onClick={() => {
              set('');
              fail(false);
              retry(n => n + 1);
            }}
          >
            重试加载
          </Button>
        )}
      </span>
    );
  return source ? (
    <img key={attempt} src={source} onError={() => fail(true)} loading='lazy' referrerPolicy='no-referrer' alt='图片预览' />
  ) : local ? (
    <small role='status'>正在加载图片…</small>
  ) : null;
}
export function Upload({ choose }: { choose?: (id: string) => void }) {
  const ask = useConfirm();
  const { busy, save } = useConsole();
  return (
    <label className={buttonVariants({ className: 'upload cursor-pointer' })}>
      <UploadIcon aria-hidden='true' /> 上传图片
      <input
        type='file'
        accept='image/png,image/jpeg,image/webp,image/gif'
        disabled={busy}
        onChange={async e => {
          const file = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (!file) return;
          if (file.size > 5242880) return void ask({ title: '无法上传图片', description: '图片不能超过 5 MB' });
          const result = await save('upload', file);
          if (result?.uploaded) choose?.(result.uploaded);
        }}
      />
    </label>
  );
}
export function Gallery({
  choose,
  selected,
  ids,
  previewIds,
  references
}: {
  ids?: string[];
  previewIds?: string[];
  references?: Map<string, Set<string>>;
  choose?: (id: string) => void;
  selected?: string;
}) {
  const { state } = useConsole();
  const [view, show] = useState('');
  const images = previewIds ?? ids ?? state.assets;
  const position = images.indexOf(view);
  const controls = useRef<HTMLDivElement>(null);
  function move(next: number) {
    if (!images[next]) return;
    // A disabled end button loses focus. Keep arrow navigation inside the dialog.
    if (next === 0 || next === images.length - 1) controls.current?.focus({ preventScroll: true });
    show(images[next]);
  }
  return (
    <div
      className='gallery'
      onKeyDown={e => {
        if (!view || position < 0 || e.ctrlKey || e.metaKey || e.altKey) return;
        const next = e.key === 'ArrowLeft' ? position - 1 : e.key === 'ArrowRight' ? position + 1 : -1;
        if (images[next]) {
          e.preventDefault();
          move(next);
        }
      }}
    >
      {!!view && (
        <Dialog title='素材预览' close={() => show('')}>
          <div className='large'>
            {images.length > 1 && position >= 0 && (
              <div ref={controls} tabIndex={-1} role='group' aria-label='切换素材' className='row mb-3'>
                <Button size='sm' disabled={!position} onClick={() => move(position - 1)}>
                  上一张
                </Button>
                <small role='status'>
                  {position + 1} / {images.length}
                </small>
                <Button size='sm' disabled={position === images.length - 1} onClick={() => move(position + 1)}>
                  下一张
                </Button>
              </div>
            )}
            <Picture id={view} />
            <p>{view}</p>
            {references && <p>引用来源　{Array.from(references.get(view) ?? []).join('、') || '未发现已保存内容的静态引用'}</p>}
          </div>
        </Dialog>
      )}
      {(ids ?? state.assets).map(id => (
        <Button
          key={id}
          title={choose ? '选择图片' : '查看素材'}
          aria-pressed={choose ? selected === id : undefined}
          variant={selected === id ? 'default' : 'outline'}
          aria-label={(choose ? '选择图片 ' : '查看素材 ') + id}
          onClick={() => (choose ? choose(id) : show(id))}
        >
          <Picture id={id} thumbnail />
          <small>
            {id.slice(0, 8)}.{id.split('.')[1]} {references && ' · ' + (references.get(id)?.size ?? 0) + ' 个来源'}
          </small>
        </Button>
      ))}
    </div>
  );
}

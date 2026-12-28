import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useState, useEffect, useRef } from 'preact/hooks';
import { resolveAPIUrl } from '@/api/runtime';
import type { ReplyCanvas } from '@/api/console';
import { useConsole } from './shared';
export type Samples = Record<string, string>;
export function interpolate(text: string, values: Samples) {
  return text.replace(/\{\{([\w.:@/-]{1,300})\}\}/g, (_, key) => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : '—'));
}
export type VariableProps = {
  values: Samples;
  sample: (values: Samples) => void;
  editor?: import('preact').RefObject<HTMLTextAreaElement>;
};
export function VariableText({
  text,
  update,
  label,
  values,
  sample,
  editor,
  mentions
}: VariableProps & {
  mentions?: (start: number, end: number) => import('preact').ComponentChildren;
  text: string;
  update: (text: string) => void;
  label: string;
}) {
  const { state } = useConsole();
  const local = useRef<HTMLTextAreaElement>(null);
  const input = editor ?? local;
  const tokens = Array.from(text.matchAll(/\{\{([\w.:@/-]{1,300})\}\}/g)).slice(0, 16);
  const [at, showAt] = useState<number>();
  const [limit, warn] = useState(false);
  return (
    <div>
      <label>
        {label}
        <Textarea
          rows={3}
          maxLength={4000}
          placeholder='输入要发送的消息'
          ref={input}
          value={text}
          onInput={e => {
            warn(false);
            const { value, selectionStart } = e.currentTarget;
            showAt(mentions && value[selectionStart - 1] === '@' ? selectionStart - 1 : undefined);
            update(value);
          }}
        />
      </label>
      {mentions && at !== undefined && text[at] === '@' && (
        <div className='flex flex-wrap gap-1 mt-2' onClick={() => showAt(undefined)}>
          {mentions(at, at + 1)}
        </div>
      )}
      {limit && (
        <small role='alert' className='warn'>
          插入后超过 4000 字，请先精简内容。
        </small>
      )}
      {tokens.length > 0 && (
        <div className='mt-2 flex flex-wrap gap-1'>
          {tokens.map(token => (
            <Button
              key={token.index}
              size='sm'
              variant='secondary'
              title={token[0]}
              aria-label={'选中变量 ' + token[1]}
              onClick={() => {
                const el = input.current!;
                el.focus();
                el.setSelectionRange(token.index!, token.index! + token[0].length);
              }}
            >
              <span className='truncate'>{state.variables.find(v => v.key === token[1])?.title ?? token[1]}</span>
            </Button>
          ))}
        </div>
      )}
      <SampleFields
        values={values}
        sample={sample}
        insert={key => {
          const el = input.current!;
          const code = '{{' + key + '}}';
          if (el.value.length - (el.selectionEnd - el.selectionStart) + code.length > el.maxLength) return warn(true);
          warn(false);
          el.setRangeText(code, el.selectionStart, el.selectionEnd, 'end');
          update(el.value);
          el.focus();
        }}
      />
    </div>
  );
}

export function SampleFields({ values, sample, insert }: VariableProps & { insert?: (key: string) => void }) {
  const { state } = useConsole();
  const [editing, edit] = useState(false);
  if (!state.variables.length) return null;
  return (
    <div className='variable-list'>
      <div className='flex items-center justify-between'>
        <b>{insert ? '点击插入变量' : '预览数据'}</b>
        <Button size='sm' variant='ghost' onClick={() => edit(!editing)}>
          {editing ? '完成' : '修改示例'}
        </Button>
      </div>
      {editing && <small>示例仅用于预览，发送时会替换为实际值。</small>}
      {state.variables.map(({ key, title, example }) => {
        const value = values[key] ?? example;
        const props = {
          'aria-label': title + '示例',
          value,
          onInput: (e: Event) => sample({ ...values, [key]: (e.currentTarget as HTMLInputElement | HTMLTextAreaElement).value })
        };
        const content = (
          <>
            <span className='truncate'>{title}</span>
            <span className='truncate text-muted-foreground font-normal'>{value || '—'}</span>
          </>
        );
        return (
          <div key={key} className='min-w-0'>
            {insert ? (
              <Button className='variable-row' variant='ghost' aria-label={'插入变量 ' + key} title={title + ' · {{' + key + '}}'} onClick={() => insert(key)}>
                {content}
              </Button>
            ) : (
              <div className='variable-row'>{content}</div>
            )}
            {editing && (key === 'help.commands' ? <Textarea rows={4} maxLength={16000} {...props} /> : <Input maxLength={1000} {...props} />)}
          </div>
        );
      })}
    </div>
  );
}

export function CanvasPreview({ canvas, values, download = false }: { canvas: ReplyCanvas; values: Samples; download?: boolean }) {
  const { token } = useConsole();
  const [result, set] = useState({ url: '', clipped: false });
  const [error, fail] = useState('');
  const [pending, loading] = useState(false);
  const body = JSON.stringify({ canvas, values, workflow: Object.prototype.hasOwnProperty.call(values, 'result') });
  useEffect(() => {
    const abort = new AbortController();
    loading(true);
    fail('');
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(resolveAPIUrl('api/console/preview'), {
          method: 'POST',
          body,
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          signal: abort.signal
        });
        if (!res.ok || !res.headers.get('content-type')?.includes('image/png')) throw Error((await res.json()).message || '图片预览失败');
        const blob = await res.blob();
        if (!abort.signal.aborted) set({ url: URL.createObjectURL(blob), clipped: res.headers.get('X-Console-Clipped') === 'true' });
      } catch (e) {
        if (!abort.signal.aborted) fail(e instanceof Error ? e.message : '图片预览失败');
      } finally {
        if (!abort.signal.aborted) loading(false);
      }
    }, 130);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [body, token]);
  useEffect(() => () => URL.revokeObjectURL(result.url), [result.url]);
  return (
    <div className='png'>
      {result.url && !error && <img alt='设计图实时预览' src={result.url} draggable={false} />}
      {(pending || error || result.clipped) && <small className='renderStatus'>{error || (pending ? '正在渲染…' : '文字超出图层，请增高或缩小字号')}</small>}
      {download && result.url && !pending && !error && (
        <a className='download' href={result.url} download='alemonjs.png'>
          下载 PNG ↓
        </a>
      )}
    </div>
  );
}

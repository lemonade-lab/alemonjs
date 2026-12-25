import { useState, useEffect, useRef } from 'preact/hooks';
import { resolveAPIUrl } from '@/api/runtime';
import type { ReplyCanvas } from '@/api/console';
import { useConsole } from './shared';
export type Samples = Record<string, string>;
export function interpolate(text: string, values: Samples) {
  return text.replace(/\{\{([\w.:@/-]{1,300})\}\}/g, (_, key) => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : '—'));
}
export function VariableText({ text, update, label }: { text: string; update: (text: string) => void; label: string }) {
  const { state } = useConsole();
  const input = useRef<HTMLTextAreaElement>(null);
  return (
    <div>
      <label>
        {label}
        <textarea rows={3} maxLength={4000} placeholder='输入要发送的消息' ref={input} value={text} onInput={e => update(e.currentTarget.value)} />
      </label>
      <select
        aria-label='插入变量'
        className='varPick'
        value=''
        onChange={e => {
          const el = input.current!;
          const code = '{{' + e.currentTarget.value + '}}';
          const caret = el.selectionStart + code.length;
          update(text.slice(0, el.selectionStart) + code + text.slice(el.selectionEnd));
          requestAnimationFrame(() => {
            el.focus();
            el.setSelectionRange(caret, caret);
          });
        }}
      >
        <option value='' disabled>
          ＋ 插入动态变量
        </option>
        {state.variables.map(v => (
          <option key={v.key} value={v.key}>
            {v.title}
          </option>
        ))}
      </select>
    </div>
  );
}
export function SampleFields({ values, update }: { values: Samples; update: (next: Samples) => void }) {
  const { state } = useConsole();
  return (
    <details className='samples'>
      <summary>预览变量 · 模拟数据</summary>
      <p>修改只影响预览。发送时使用实际事件和插件数据。</p>
      {state.variables.map(v => (
        <label key={v.key}>
          {v.title}
          {v.key === 'help.commands' ? (
            <textarea rows={4} value={values[v.key]} maxLength={16000} onInput={e => update({ ...values, [v.key]: e.currentTarget.value })} />
          ) : (
            <input value={values[v.key]} maxLength={1000} onInput={e => update({ ...values, [v.key]: e.currentTarget.value })} />
          )}
        </label>
      ))}
    </details>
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

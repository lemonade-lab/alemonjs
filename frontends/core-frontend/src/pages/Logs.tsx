import './diagnostics.scss';
import { Terminal } from 'lucide-preact';
import { Empty } from '@/components/ui/empty-icon';
import { Input } from '@/components/ui/input';
import { useRef, useState } from 'preact/hooks';
import { admin } from '../api/console';
import { useConsole } from './shared';
import { useVisiblePoll } from './useVisiblePoll';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';

type Row = { seq: number; time: number; level: string; plugin: string; text: string; operationId?: string };
type Batch = { stream: string; seq: number; gap: boolean; items: Row[] };

export default function Logs({ initial, trace }: { initial: string; trace: (id: string) => void }) {
  const { token } = useConsole();
  const [rows, setRows] = useState<(Row & { stamp: string })[]>([]);
  const [query, search] = useState(initial);
  const [plugin, filterPlugin] = useState('');
  const [level, choose] = useState('');
  const [paused, pause] = useState(false);
  const [gap, markGap] = useState(false);
  const [error, fail] = useState('');
  const cursor = useRef({ stream: '', after: 0 });

  async function refresh(signal: AbortSignal) {
    try {
      const result = await admin<Batch>(token, 'logs', '', cursor.current, signal);
      if (signal.aborted) return;
      const { stream, after } = cursor.current;
      const reset = stream !== result.stream || result.seq < after;
      const items = reset ? result.items : result.items.filter(r => r.seq > after);
      cursor.current = { stream: result.stream, after: result.seq };
      if (reset || items.length)
        setRows(old => [...(reset ? [] : old), ...items.map(r => ({ ...r, stamp: new Date(r.time).toLocaleTimeString() }))].slice(-500));
      if (result.gap) markGap(true);
      fail('');
    } catch {
      if (!signal.aborted) fail('读取失败，将自动重试');
    }
  }
  useVisiblePoll(!paused, 1500, refresh, true);
  const term = query.trim().toLowerCase();
  const visible = rows
    .filter(
      r =>
        (!plugin || plugin === r.plugin) && (!level || r.level === level) && (!term || [r.plugin, r.text, r.operationId].join(' ').toLowerCase().includes(term))
    )
    .reverse();

  return (
    <Card>
      <h2>
        实时日志 · {visible.length} / {rows.length}
      </h2>
      <p>最近 500 条框架日志，最新记录在前。结构化数据仅显示消息摘要。</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <select className='list-search' aria-label='日志来源' value={plugin} onChange={e => filterPlugin(e.currentTarget.value)}>
          <option value=''>全部来源</option>
          {Array.from(new Set([plugin, ...rows.map(r => r.plugin)]))
            .filter(Boolean)
            .map(name => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
        </select>
        <Input
          style={{ flex: '1 1 160px' }}
          aria-label='搜索日志'
          placeholder='插件、关键词或操作编号'
          value={query}
          onInput={e => search(e.currentTarget.value)}
        />
        <select
          className='h-9 min-w-0 rounded-md border border-solid border-input bg-background px-3 py-1 text-sm'
          aria-label='日志级别'
          value={level}
          onChange={e => choose(e.currentTarget.value)}
        >
          <option value=''>全部级别</option>
          {['trace', 'debug', 'info', 'mark', 'warn', 'error', 'fatal'].map(l => (
            <option key={l}>{l}</option>
          ))}
        </select>
        <Button onClick={() => pause(!paused)}>{paused ? '恢复刷新' : '暂停刷新'}</Button>
      </div>
      {error && <Alert variant='warning'>{error}</Alert>}
      {gap && <Alert variant='warning'>日志已轮换或服务已重启，部分记录无法补齐。</Alert>}
      {!visible.length && <Empty icon={Terminal}>{rows.length ? '没有匹配的日志' : '暂无日志'}</Empty>}
      <div className='data-list'>
        {visible.map(r => (
          <p className='log-row border-t py-2 text-sm' key={r.seq} style={{ overflowWrap: 'anywhere' }}>
            <time>{r.stamp}</time>
            <b data-level={r.level}>{r.level.toUpperCase()}</b>
            <span>
              <strong>{r.plugin}</strong>
              {'\u3000'}
              {r.text}
              {r.operationId && <small> · {r.operationId}</small>}
              {r.plugin === '消息追踪' && r.operationId && <Button onClick={() => r.operationId && trace(r.operationId)}>查看追踪</Button>}
            </span>
          </p>
        ))}
      </div>
    </Card>
  );
}

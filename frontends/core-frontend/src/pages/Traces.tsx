import './diagnostics.scss';
import { Summary } from './Summary';
import { Input } from '@/components/ui/input';
import { useState } from 'preact/hooks';
import { admin } from '../api/console';
import { useConsole, Dialog } from './shared';
import { useVisiblePoll } from './useVisiblePoll';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';

type Trace = { id: string; time: number; account: string; result: string; truncated?: boolean; steps: { ms: number; label: string; plugin?: string }[] };

export default function Traces({ initial, logs }: { initial: string; logs: (id: string) => void }) {
  const { token } = useConsole();
  const [rows, setRows] = useState<(Trace & { stamp: string })[]>([]);
  const [selected, select] = useState(initial);
  const [query, search] = useState(initial);
  const [error, fail] = useState(false);
  async function refresh(signal: AbortSignal) {
    try {
      const next = await admin<Trace[]>(token, 'message-traces', '', {}, signal);
      if (signal.aborted) return;
      setRows(next.map(r => ({ ...r, stamp: new Date(r.time).toLocaleTimeString() })));
      fail(false);
    } catch {
      if (!signal.aborted) fail(true);
    }
  }
  useVisiblePoll(!rows.some(r => r.id === selected), 3500, refresh, true);
  const matches = rows.filter(r => [r.id, r.account, r.result, r.stamp].join(' ').includes(query.trim()));
  return (
    <Card>
      <h2>消息追踪 · {matches.length}</h2>
      <p>近 15 分钟最多 100 条已结束的消息。时间从框架收到标准事件开始，发送成功仅代表接口返回成功。</p>
      <Input aria-label='筛选消息' placeholder='账号、时间、结果或编号' value={query} onInput={e => search(e.currentTarget.value)} />
      {error && <Alert variant='warning'>读取追踪失败，将自动重试</Alert>}
      {!matches.length && <p>未找到记录，消息可能尚未进入框架或已超出保留范围。</p>}
      <div className='data-list'>
        {matches.map(r => (
          <div key={r.id}>
            <Button variant='ghost' onClick={() => select(r.id)}>
              {r.stamp} · {r.account} · <b>{r.result}</b>
            </Button>
            {selected === r.id && (
              <Dialog title='追踪详情' close={() => select('')}>
                <Summary
                  values={{
                    最后步骤: r.steps.length ? '+' + r.steps[r.steps.length - 1].ms + ' ms' : '—',
                    步骤数: r.steps.length,
                    涉及插件: new Set(r.steps.map(s => s.plugin).filter(Boolean)).size
                  }}
                />
                <ol className='data-list text-sm tabular-nums' style={{ paddingInlineStart: 18 }}>
                  {r.steps.map((s, i) => (
                    <li key={i}>
                      +{s.ms} ms{'\u3000'}
                      {s.label} {s.plugin}
                    </li>
                  ))}
                </ol>
                {r.truncated && <p>仅显示前 48 个步骤</p>}
                <small>{r.id}</small> <Button onClick={() => logs(r.id)}>关联日志</Button>
              </Dialog>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}

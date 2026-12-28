import { Slider } from '@/components/ui/slider';
import { Item, ItemContent } from '@/components/ui/item';
import { lazy, Suspense } from 'preact/compat';
import { Collapsible } from '@/components/ui/collapsible';
import { Alert } from '@/components/ui/alert';
import { Chart, sampleGapMs } from '@/components/ui/chart';
import { Progress } from '@/components/ui/progress';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { PluginMetrics } from './PluginTable';
import { Badge } from '@/components/ui/badge';
import { Empty } from '@/components/ui/empty';
import { Loading } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useState, useEffect } from 'preact/hooks';
import { admin } from '../api/console';
import { useConsole } from './shared';
import { useVisiblePoll } from './useVisiblePoll';
// The overview shares this module but never uses the table or its form controls.
const PluginTable = lazy(() => import('./PluginTable'));
type Point = { messages: number; time: number; cpu: number; rss: number; heap: number; capacity: number; lag: number };
type Data = {
  samples: Point[];
  uptime: number;
  free: number;
  system: number;
  received: number;
  sent: number;
  errors: number;
  avg: number;
  p95: number;
  p99: number;
  plugins: PluginMetrics[];
};
const mb = (v: number) => (v / 1048576).toFixed(1) + ' MB';
const series = [
  { label: 'CPU 占用', key: 'cpu', format: (v: number) => v + '%', color: 'var(--accent)' },
  { label: '常驻内存', key: 'rss', format: mb, color: 'var(--link)' },
  { label: '消息 / 5 秒', key: 'messages', format: (v: number) => v + ' 条', color: 'var(--good)' }
] as const;
export default function Performance({ compact = false, range, chooseRange }: { compact?: boolean; range: string; chooseRange?: (v: string) => void }) {
  const [hover, preview] = useState<number>();
  const [cursor, inspect] = useState<number>();

  const [connectionError, connectionFailed] = useState('');
  const { token } = useConsole();
  const [data, set] = useState<Data>();
  const [error, fail] = useState('');
  const [bots, setBots] = useState<{ Platform: string; BotId: string; state: string; reconnects?: number }[]>([]);
  async function connections() {
    try {
      connectionFailed('');
      setBots(await admin<typeof bots>(token, 'social', '', { op: 'bots', refresh: true }));
    } catch (e) {
      connectionFailed(String(e));
    }
  }
  async function refresh() {
    try {
      set(await admin<Data>(token, 'metrics', '', {}));
      fail('');
    } catch (e) {
      fail(String(e));
    }
  }
  useEffect(() => {
    void refresh();
    if (!compact) void connections();
  }, []);
  useVisiblePoll(true, 5000, refresh);
  if (!data) return error ? <Alert variant='warning'>{error}</Alert> : <Loading>正在读取性能数据…</Loading>;
  const p = data.samples[data.samples.length - 1];
  const samples = data.samples.filter(point => point.time >= p.time - Number(range) * 60000);
  const fixed = samples.some(point => point.time === cursor);
  const position = samples.findIndex(point => point.time === (fixed ? cursor : hover));
  const time = (ms: number) => new Date(ms).toLocaleTimeString();
  const gaps = samples.flatMap((point, i) =>
    i && point.time - samples[i - 1].time > sampleGapMs ? [time(samples[i - 1].time) + ' – ' + time(point.time)] : []
  );
  const summary = '最近 ' + range + ' 分钟 · ' + (samples.length === 1 ? '正在积累采样' : '更新于 ' + time(p.time));
  const index = position < 0 ? samples.length - 1 : position;
  const selected = samples[index];
  const charts = (
    <div className={compact ? 'metrics' : 'opsGrid'}>
      {series.map(({ key, label, format, color }) => (
        <div key={key}>
          <small>{label}</small>
          <b className='block text-lg tabular-nums'>{format(selected[key] ?? 0)}</b>
          <Chart
            compact={compact}
            cursor={index}
            inspect={
              compact
                ? undefined
                : t => {
                    preview(undefined);
                    inspect(t);
                  }
            }
            hover={compact || fixed ? undefined : preview}
            label={label}
            color={color}
            format={format}
            points={samples.map(point => ({ time: point.time, value: point[key] ?? 0 }))}
          />
        </div>
      ))}
    </div>
  );
  if (compact)
    return (
      <>
        <small>{summary}</small>
        {charts}
        <p>
          本分钟处理 {data.received} 条消息 · 成功回执 {data.sent} 次 · <span className={data.errors ? 'warn' : ''}>异常 {data.errors} 次</span>
        </p>
        {error && <Alert variant='warning'>{error}</Alert>}
      </>
    );
  return (
    <>
      <Card>
        <div className='row'>
          <h2>进程资源</h2>
          <ToggleGroup
            label='趋势时间范围'
            value={range}
            items={['5', '15', '60'].map(value => ({ value, label: value + ' 分钟' }))}
            onValueChange={v => {
              preview(undefined);
              inspect(undefined);
              chooseRange?.(v);
            }}
          />
        </div>
        <p>
          已运行 {Math.floor(data.uptime / 3600)} 时 {Math.floor(data.uptime / 60) % 60} 分 · 每 5 秒采样 · {samples.length} 个采样点
        </p>
        {error && <Alert variant='warning'>{error}</Alert>}
        {samples.length === 1 && <p>正在积累采样</p>}
        {!!gaps.length && (
          <Collapsible className='my-2 rounded-md bg-muted px-2' label={'采样中断 · ' + gaps.length + ' 处'}>
            {gaps.map(gap => (
              <p>{gap}</p>
            ))}
          </Collapsible>
        )}
        <div className='row sampling'>
          <small>
            {position < 0 ? '最新采样' : fixed ? '选中采样' : '预览采样'} · {new Date(selected.time).toLocaleTimeString()}
          </small>
          <Slider
            disabled={samples.length < 2}
            aria-label='查看历史采样'
            min={0}
            max={samples.length - 1}
            value={index}
            aria-valuetext={new Date(selected.time).toLocaleTimeString()}
            onInput={e => inspect(samples[Number(e.currentTarget.value)].time)}
          />
          <Button size='sm' disabled={!fixed} onClick={() => inspect(undefined)}>
            跟随最新
          </Button>
        </div>
        {charts}
        <div className='opsGrid'>
          <div>
            <p>
              堆内存 {mb(p.heap)} / {mb(p.capacity)}
            </p>
            <Progress label='堆内存占用率' value={(100 * p.heap) / p.capacity} />
          </div>
          <div>
            <p>
              系统可用内存 {mb(data.free)} / {mb(data.system)}
            </p>
            <Progress label='系统可用内存比例' value={(100 * data.free) / data.system} />
          </div>
        </div>
        <p>事件循环额外延迟 P99 {p.lag} ms　单核满载为 100%，最多保留一小时。</p>
      </Card>
      <Card>
        <div className='row'>
          <h2>平台连接</h2>
          <Button onClick={connections}>刷新连接</Button>
        </div>
        {connectionError && <Alert variant='warning'>{connectionError}</Alert>}
        {!connectionError && !bots.length && <Empty>尚未收到账号状态</Empty>}
        {bots.map(b => (
          <Item key={b.Platform + '-' + b.BotId}>
            <ItemContent>
              <b>
                {b.Platform} · {b.BotId}
              </b>
            </ItemContent>
            <Badge variant={b.state === 'ready' ? 'success' : 'secondary'}>
              {b.state === 'observed' ? '已收到事件' : b.state === 'ready' ? '在线' : b.state}
              {b.reconnects !== undefined ? ' · 重连 ' + b.reconnects + ' 次' : ''}
            </Badge>
          </Item>
        ))}
      </Card>
      <Card>
        <h2>本分钟消息</h2>
        <p>
          处理 {data.received} 条　成功回执 {data.sent} 次　异常 {data.errors} 次
        </p>
        <div className='row item'>
          <b>平均 {data.avg} ms</b>
          <b>P95 {data.p95} ms</b>
          <b>P99 {data.p99} ms</b>
        </div>
        <Suspense fallback={<Loading>正在加载处理器列表…</Loading>}>
          <PluginTable plugins={data.plugins} />
        </Suspense>
      </Card>
    </>
  );
}

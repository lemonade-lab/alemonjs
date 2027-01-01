import { Slider } from '@/components/ui/slider';
import { lazy, Suspense } from 'preact/compat';

import { Alert } from '@/components/ui/alert';
import { Chart, sampleGapMs } from '@/components/ui/chart';
import { Progress } from '@/components/ui/progress';
import { ToggleGroup } from '@/components/ui/toggle-group';
import type { PluginMetrics } from './PluginTable';
import { Loading } from '@/components/ui/skeleton';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useState } from 'preact/hooks';
import { admin } from '../api/console';
import { useConsole, Task, Sections } from './shared';
import { useVisiblePoll } from './useVisiblePoll';
// The overview shares this module but never uses the table or its form controls.
const Connections = lazy(() => import('./Connections'));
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
  const [metric, selectMetric] = useState<string>('cpu');
  const [hover, preview] = useState<number>();
  const [cursor, inspect] = useState<number>();

  const { token } = useConsole();
  const [data, set] = useState<Data>();
  const [error, fail] = useState('');
  async function refresh(signal: AbortSignal) {
    try {
      const next = await admin<Data>(token, 'metrics', '', {}, signal);
      if (signal.aborted) return;
      set(next);
      fail('');
    } catch (e) {
      if (!signal.aborted) fail(String(e));
    }
  }
  useVisiblePoll(true, 5000, refresh, true);
  if (!data) return error ? <Alert variant='warning'>{error}</Alert> : <Loading>正在读取性能数据…</Loading>;
  if (!data.samples.length) return <p role='status'>等待首个性能采样…</p>;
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
    <div className='trend-panel'>
      <div className='trend-tabs' role='group' aria-label='切换趋势指标'>
        {series.map(({ key, label, format }) => (
          <button type='button' key={key} aria-pressed={metric === key} onClick={() => selectMetric(key)}>
            <small>{label}</small>
            <strong>{format(selected[key] ?? 0)}</strong>
          </button>
        ))}
      </div>
      {series
        .filter(item => item.key === metric)
        .map(({ key, label, format, color }) => (
          <div key={key}>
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
            <div className='row'>
              <small>{time(samples[0].time)}</small>
              <small>
                {label} · {time(selected.time)}
              </small>
              <small>{time(p.time)}</small>
            </div>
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
    <Sections names={['资源趋势', '平台连接', '处理器']}>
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
          <Task title={'采样中断 · ' + gaps.length + ' 处'}>
            {gaps.map(gap => (
              <p>{gap}</p>
            ))}
          </Task>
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
        <Task title='内存与延迟'>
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
          <p>
            事件循环额外延迟 P99 {p.lag} ms{'\u3000'}单核满载为 100%，最多保留一小时。
          </p>
        </Task>
      </Card>
      <Suspense fallback={<Loading>正在读取平台连接…</Loading>}>
        <Connections />
      </Suspense>
      <Card>
        <h2>本分钟消息</h2>
        <p>
          处理 {data.received} 条{'\u3000'}成功回执 {data.sent} 次{'\u3000'}异常 {data.errors} 次
        </p>
        <div className='row'>
          <b>平均 {data.avg} ms</b>
          <b>P95 {data.p95} ms</b>
          <b>P99 {data.p99} ms</b>
        </div>
        <Suspense fallback={<Loading>正在加载处理器列表…</Loading>}>
          <PluginTable plugins={data.plugins} />
        </Suspense>
      </Card>
    </Sections>
  );
}

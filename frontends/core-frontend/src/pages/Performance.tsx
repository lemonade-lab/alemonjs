import { useState, useEffect } from 'preact/hooks';
import { admin } from '../api/console';
import { useConsole } from './shared';
import { useVisiblePoll } from './useVisiblePoll';
type Point = { time: number; cpu: number; rss: number; heap: number; capacity: number; lag: number };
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
  plugins: { name: string; count: number; avg: number; errors: number }[];
};
const mb = (v: number) => (v / 1048576).toFixed(1) + ' MB';
function Trend({ points, field }: { points: Point[]; field: 'cpu' | 'rss' }) {
  const max = Math.max(1, ...points.map(x => x[field]));
  return (
    <svg aria-label={field + ' 趋势'} viewBox='0 0 400 70' width='100%' preserveAspectRatio='none'>
      {[8, 35, 62].map(y => (
        <path d={'M0 ' + y + 'h400'} stroke='currentColor' opacity='.12' />
      ))}
      <polyline
        fill='none'
        stroke='var(--primary, #199985)'
        strokeWidth='2'
        points={points.map((x, i) => (i * 400) / Math.max(1, points.length - 1) + ',' + (65 - (60 * x[field]) / max)).join(' ')}
      />
    </svg>
  );
}
export default function Performance({ compact = false }: { compact?: boolean }) {
  const { token } = useConsole();
  const [data, set] = useState<Data>();
  const [error, fail] = useState('');
  const [bots, setBots] = useState<{ Platform: string; BotId: string; state: string; reconnects?: number }[]>([]);
  async function connections() {
    try {
      setBots(await admin<typeof bots>(token, 'social', '', { op: 'bots', refresh: true }));
    } catch (e) {
      fail(String(e));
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
  if (!data) return <p>{error || '正在读取性能数据…'}</p>;
  const p = data.samples[data.samples.length - 1];
  if (compact)
    return (
      <p>
        CPU {p.cpu}%　常驻内存 {mb(p.rss)}　本分钟处理 {data.received} 条消息
      </p>
    );
  return (
    <>
      <section className='card'>
        <div className='row'>
          <h2>进程资源</h2>
          <small>
            运行 {Math.floor(data.uptime / 3600)} 时 {Math.floor(data.uptime / 60) % 60} 分 · 每 5 秒采样
          </small>
        </div>
        {error && <p className='warn'>{error}</p>}
        <div className='opsGrid'>
          {(['cpu', 'rss'] as const).map(key => (
            <div>
              <h3>{key === 'cpu' ? 'CPU · ' + p.cpu + '%' : '常驻内存 · ' + mb(p.rss)}</h3>
              <Trend points={data.samples} field={key} />
              <small>
                {new Date(data.samples[0].time).toLocaleTimeString()} — {new Date(p.time).toLocaleTimeString()}
              </small>
            </div>
          ))}
        </div>
        <p>
          堆内存 {mb(p.heap)} / {mb(p.capacity)}　系统空闲 {mb(data.free)} / {mb(data.system)}　事件循环额外延迟 P99 {p.lag} ms　单核满载为
          100%，最多保留一小时。
        </p>
      </section>
      <section className='card'>
        <div className='row'>
          <h2>平台连接</h2>
          <button onClick={connections}>刷新连接</button>
        </div>
        {!bots.length && <p>尚未收到账号状态</p>}
        {bots.map(b => (
          <div className='row item'>
            <b>
              {b.Platform} · {b.BotId}
            </b>
            <span>
              {b.state === 'observed' ? '已收到事件' : b.state === 'ready' ? '在线' : b.state}
              {b.reconnects !== undefined ? ' · 重连 ' + b.reconnects + ' 次' : ''}
            </span>
          </div>
        ))}
      </section>
      <section className='card'>
        <h2>本分钟消息</h2>
        <p>
          处理 {data.received} 条　成功回执 {data.sent} 次　异常 {data.errors} 次
        </p>
        <div className='row item'>
          <b>平均 {data.avg} ms</b>
          <b>P95 {data.p95} ms</b>
          <b>P99 {data.p99} ms</b>
        </div>
        <h3>插件处理器</h3>
        {!data.plugins.length && <p>本分钟暂无处理器调用</p>}
        {data.plugins.map(x => (
          <div className='row item'>
            <b>{x.name}</b>
            <span>
              {x.count} 次 · 平均 {x.avg} ms · 异常 {x.errors} 次
            </span>
          </div>
        ))}
      </section>
    </>
  );
}

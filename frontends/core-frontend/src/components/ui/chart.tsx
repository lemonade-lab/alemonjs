import { useId } from 'preact/hooks';

// Samples normally arrive every 5 s. Allow scheduling jitter before showing a gap.
export const sampleGapMs = 10000;
export function Chart({
  label,
  points,
  format,
  color = 'var(--accent)',
  compact = false,
  cursor,
  inspect,
  hover
}: {
  label: string;
  points: { time: number; value: number }[];
  format: (value: number) => string;
  color?: string;
  compact?: boolean;
  cursor?: number;
  inspect?: (time: number) => void;
  hover?: (time?: number) => void;
}) {
  const id = useId();

  if (!points.length) return null;
  const last = points.length - 1;
  const at = cursor ?? last;
  const start = points[0].time;
  const duration = points[last].time - start;
  const peak = points.reduce((best, p, i) => (p.value > points[best].value ? i : best), 0);
  function pick(svg: SVGSVGElement, x: number, select?: (time: number) => void) {
    if (!select) return;
    const rect = svg.getBoundingClientRect();
    const target = start + (duration * (((x - rect.left) / rect.width) * 400 - 4)) / 392;
    const nearest = points.reduce((best, p) => (Math.abs(p.time - target) < Math.abs(best.time - target) ? p : best));
    select(nearest.time);
  }
  const max = Math.max(1, ...points.map(p => p.value));
  const xy = (i: number) => [duration ? 4 + ((points[i].time - start) * 392) / duration : 396, 70 - (points[i].value * 64) / max];
  const segments: number[][] = [];
  points.forEach((point, i) => {
    if (!i || point.time - points[i - 1].time > sampleGapMs) segments.push([]);
    segments[segments.length - 1].push(i);
  });
  const [x, y] = xy(at);
  const text = (i: number) => new Date(points[i].time).toLocaleTimeString() + ' · ' + format(points[i].value);
  return (
    <div className='min-w-0'>
      <svg
        role='img'
        aria-label={label + '趋势，采样 ' + text(at)}
        className='block w-full'
        height={compact ? 42 : 92}
        viewBox='0 0 400 76'
        preserveAspectRatio='none'
        onPointerMove={e => {
          if (e.pointerType === 'mouse') pick(e.currentTarget, e.clientX, hover);
        }}
        onPointerLeave={() => hover?.(undefined)}
        onPointerDown={e => pick(e.currentTarget, e.clientX, inspect)}
      >
        <defs>
          <linearGradient id={id} x1='0' y1='0' x2='0' y2='1'>
            <stop offset='0%' stopColor={color} stopOpacity={0.25} />
            <stop offset='100%' stopColor={color} stopOpacity={0.02} />
          </linearGradient>
        </defs>
        {[6, 38, 70].map(h => (
          <path key={h} d={'M4 ' + h + 'h392'} stroke='currentColor' opacity='.12' strokeDasharray='4 4' />
        ))}
        {segments.map(indices => {
          const line = indices.map(i => xy(i).join(',')).join(' ');
          const [first, y] = xy(indices[0]);
          const [end] = xy(indices[indices.length - 1]);
          return indices.length === 1 ? (
            <circle cx={first} cy={y} r={2} fill={color} />
          ) : (
            <g>
              <polygon points={first + ',70 ' + line + ' ' + end + ',70'} fill={'url(#' + id + ')'} />
              <polyline points={line} fill='none' stroke={color} strokeWidth={2} vectorEffect='non-scaling-stroke' />
            </g>
          );
        })}
        {!compact && <line x1={x} x2={x} y1='0' y2='74' stroke={color} opacity='.6' strokeDasharray='3 3' />}
        <circle cx={x} cy={y} r='3.5' fill={color} />
      </svg>
      {!compact && (
        <div className='row'>
          <small>峰值 {format(points[peak].value)}</small>
          <small>{new Date(points[peak].time).toLocaleTimeString()}</small>
        </div>
      )}
    </div>
  );
}

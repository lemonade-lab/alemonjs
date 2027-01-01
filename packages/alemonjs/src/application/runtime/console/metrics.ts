import { observeHandler } from './observation.js';
import { freemem, totalmem } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { runtimeScope } from '../../../common/runtime-scope.js';

function bucket() {
  return {
    minute: Math.floor(Date.now() / 60000),
    received: 0,
    sent: 0,
    errors: 0,
    total: 0,
    durations: [] as number[],
    plugins: new Map<string, { count: number; errors: number; total: number }>()
  };
}
let current = bucket();
const past: Pick<ReturnType<typeof bucket>, 'minute' | 'plugins'>[] = [];

export function handlerHistory() {
  const latest = minute();

  return [...past.filter(row => row.minute > latest.minute - 60), latest];
}
let intervalMessages = 0;
const samples: ReturnType<typeof sample>[] = [];
let previous = process.cpuUsage(),
  start = performance.now(),
  lag = 0;

function sample() {
  const now = performance.now(),
    cpu = process.cpuUsage(),
    memory = process.memoryUsage();
  const result = {
    time: Date.now(),
    messages: intervalMessages,
    cpu: Math.round((cpu.user - previous.user + (cpu.system - previous.system)) / Math.max(1, now - start) / 10) / 10,
    rss: memory.rss,
    heap: memory.heapUsed,
    capacity: memory.heapTotal,
    lag
  };

  intervalMessages = 0;
  previous = cpu;
  start = now;

  return result;
}
function minute() {
  if (current.minute !== Math.floor(Date.now() / 60000)) {
    past.push({ minute: current.minute, plugins: new Map([...current.plugins].slice(0, 256)) });
    if (past.length > 59) { past.shift(); }
    current = bucket();
  }

  return current;
}
export function countMessage(duration: number, error: boolean) {
  if (runtimeScope.getStore()) {
    return;
  }
  const m = minute();

  m.received++;
  if (timer) { intervalMessages++; }
  m.total += duration;
  if (error) {
    m.errors++;
  }
  if (m.durations.length < 4096) {
    m.durations.push(duration);
  } else {
    const n = Math.floor(Math.random() * m.received);

    if (n < 4096) {
      m.durations[n] = duration;
    }
  }
}
export function countSent() {
  if (!runtimeScope.getStore()) {
    minute().sent++;
  }
}
export const failureStreaks = new Map<string, number>();
export function countHandler(name: string, ms: number, error: boolean) {
  if (!name || runtimeScope.getStore()) {
    return;
  }
  observeHandler(name, error, ms);
  if (error) { failureStreaks.set(name, (failureStreaks.get(name) || 0) + 1); } else { failureStreaks.delete(name); }
  const map = minute().plugins;
  const p = map.get(name) ?? { count: 0, total: 0, errors: 0 };

  p.count++;
  p.total += ms;
  if (error) {
    p.errors++;
  }
  map.set(name, p);
}
let timer: ReturnType<typeof setInterval>;
let lastRead = 0;

export function metrics() {
  lastRead = Date.now();
  if (!timer) {
    const delay = monitorEventLoopDelay({ resolution: 20 });

    delay.enable();
    samples.length = 0;
    intervalMessages = 0;
    samples.push(sample());
    timer = setInterval(() => {
      if (Date.now() - lastRead > 3600000) {
        clearInterval(timer);
        timer = undefined;
        delay.disable();

        return;
      }
      lag = Math.max(0, Math.round(delay.percentile(99) / 1e6 - 20));
      delay.reset();
      samples.push(sample());
      while (samples.length > 720 || samples[0].time < Date.now() - 3600000) {
        samples.shift();
      }
    }, 5000);
    timer.unref();
  }
  const m = minute(),
    times = m.durations.slice().sort((a, b) => a - b);
  const pct = (p: number) => times[Math.ceil(times.length * p) - 1] ?? 0;
  const round = (v: number) => Math.round(v * 100) / 100;

  return {
    free: freemem(),
    system: totalmem(),
    uptime: Math.floor(process.uptime()),
    samples,
    received: m.received,
    sent: m.sent,
    errors: m.errors,
    avg: round(m.total / (m.received || 1)),
    p95: pct(0.95),
    p99: pct(0.99),
    plugins: [...m.plugins].map(([name, p]) => ({ name, count: p.count, errors: p.errors, avg: round(p.total / p.count) }))
  };
}

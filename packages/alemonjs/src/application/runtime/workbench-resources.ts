import { createRequire } from 'node:module';
import { getRuntimeCore, listRuntimeApps } from './store.js';
import { scheduleList } from './schedule-store.js';
import { metrics, handlerHistory } from './console/metrics.js';
import type { SubscribeValue } from '../../types/index.js';

const requirePackage = createRequire(import.meta.url);

export function incompatible(requires: Record<string, string>) {
  const versions = { node: process.versions.node, bun: process.versions.bun, alemonjs: requirePackage('alemonjs/package').version };
  const semver = requirePackage('semver');

  return Object.entries(versions)
    .filter(([key, version]) => requires[key] && (key !== 'bun' || version) && !semver.satisfies(version, requires[key]))
    .map(([key]) => key);
}

type Counts = { listeners: number; schedules: number };
const history: { time: number; counts: Map<string, Counts> }[] = [];
let timer: ReturnType<typeof setInterval> | undefined;
let lastRead = 0;

function capture() {
  const counts = new Map<string, Counts>();
  const get = (name: string) => {
    if (!counts.has(name) && counts.size < 256) {
      counts.set(name, { listeners: 0, schedules: 0 });
    }

    return counts.get(name);
  };

  for (const app of listRuntimeApps()) {
    get(app.name);
  }
  for (const lists of Object.values(getRuntimeCore().storeSubscribeList)) {
    for (const list of lists.values()) {
      list.forEach((node: { data: SubscribeValue }) => {
        const item = get(node.data.appName || 'main');

        if (item && node.data.status !== 'paused') {
          item.listeners++;
        }

        return undefined;
      });
    }
  }
  for (const task of scheduleList()) {
    const item = get(task.appName || 'main');

    if (item && task.status === 'active') {
      item.schedules++;
    }
  }
  const time = Date.now();

  if (history.length && time - history.at(-1).time < 5000) {
    history.pop();
  }
  history.push({ time, counts });
  while (history.length > 120 || history[0].time < time - 3600000) {
    history.shift();
  }
}

export function resources(name?: string) {
  lastRead = Date.now();
  capture();
  if (!timer) {
    timer = setInterval(() => {
      if (Date.now() - lastRead > 3600000) {
        clearInterval(timer);
        timer = undefined;

        return;
      }
      try {
        capture();
      } catch {
        /* Sampling must not interrupt message processing. */
      }
    }, 30000);
    timer.unref();
  }
  const { samples } = metrics();
  const buckets = handlerHistory();
  const latest = history.at(-1);
  const names = new Set([...latest.counts.keys(), ...buckets.flatMap(row => [...row.plugins.keys()])]);
  const selected = name ? [...names].filter(key => key === name) : [...names];
  const plugins = [];
  let remaining = 192000;

  for (const key of selected) {
    const totals = { count: 0, errors: 0, ms: 0 };
    const handlers = buckets.map(({ minute, plugins }) => {
      const row = plugins.get(key);
      const count = row?.count ?? 0;
      const ms = Math.round(row?.total ?? 0);
      const errors = row?.errors ?? 0;

      totals.count += count;
      totals.errors += errors;
      totals.ms += ms;

      return { time: minute * 60000, count, errors, ms };
    });
    const points = history.slice(name ? -120 : -12).map(({ time, counts }) => ({
      time,
      ...(counts.get(key) ?? { listeners: 0, schedules: 0 })
    }));
    const entry = { name: key, ...totals, handlers: handlers.slice(name ? -60 : -12), points };

    remaining -= Buffer.byteLength(JSON.stringify(entry));
    if (remaining < 0) {
      break;
    }
    plugins.push(entry);
  }

  return {
    plugins,
    truncated: selected.length > plugins.length,
    process: samples.slice(-60).map(({ time, cpu, heap, rss }) => ({ time, cpu, heap, rss })),
    alemonjs: requirePackage('alemonjs/package').version,
    node: process.versions.node,
    bun: process.versions.bun,
    platform: process.platform,
    arch: process.arch
  };
}

import { readFileSync } from 'node:fs';
import { schedulePanel } from '../runtime/schedule-store.js';
import { metrics } from '../runtime/console/metrics.js';
import { listRuntimeApps } from '../runtime/store.js';

function frameworkVersion(): string | null {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));

    return pkg.name === 'alemonjs' ? pkg.version : null;
  } catch {
    return null;
  }
}
const version = frameworkVersion();

/** Process-wide, read-only snapshot. CPU is percent of one core. No app errors, paths or configuration. */
export function useRuntimeStatus() {
  const { samples, uptime, errors } = metrics();
  const { tasks } = schedulePanel();
  const last = samples[samples.length - 1];
  const warmed = samples.length > 1 && Date.now() - last.time < 15000;

  return {
    version,
    uptime,
    sampledAt: last.time,
    cpu: last.cpu,
    rss: last.rss,
    heap: last.heap,
    loopP99: warmed ? last.lag : null,
    minuteErrors: errors,
    schedules: {
      total: tasks.length,
      active: tasks.filter(t => t.status === 'active').length,
      running: tasks.filter(t => t.running).length,
      withFailures: tasks.filter(t => t.failures > 0).length
    },
    apps: listRuntimeApps().map(({ name, status }) => ({ name, status }))
  };
}

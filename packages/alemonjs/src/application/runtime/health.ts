import { resourceReport } from './resources.js';
import { handovers } from './handover.js';
import { listRuntimeApps } from './store.js';
import { schedulePanel } from './schedule-store.js';
export const safeMode = () => process.env.ALEMON_SAFE_MODE === '1';
let phase: 'starting' | 'ready' | 'stopping' | 'safe' = 'starting';
let beat: NodeJS.Timeout;
let last = 0,
  delay = 0;

function heartbeat() {
  const now = performance.now();

  delay = last ? Math.max(0, Math.round(now - last - 10000)) : 0;
  last = now;
  if (process.env.ALEMON_GUARDED === '1' && process.connected) { process.send?.({ type: 'alemon.heartbeat', phase }, () => {}); }
}
export function markPhase(value: typeof phase) {
  phase = value;
  clearInterval(beat);
  last = 0;
  if (phase === 'ready' || phase === 'safe') {
    heartbeat();
    beat = setInterval(heartbeat, 10000);
    beat.unref();
  }
}
export function healthStatus() {
  return {
    phase,
    live: phase !== 'stopping',
    ready: phase === 'ready',
    safe: safeMode(),
    guarded: process.env.ALEMON_GUARDED === '1',
    reason: safeMode() ? process.env.ALEMON_GUARD_REASON : undefined,
    uptime: Math.floor(process.uptime()),
    delay,
    apps: listRuntimeApps().map(a => ({ name: a.name, status: a.status })),
    resources: resourceReport(),
    handover: handovers(),
    tasks: schedulePanel().tasks.length
  };
}
export function probe(ready: boolean) {
  return ready ? phase === 'ready' : phase !== 'stopping';
}

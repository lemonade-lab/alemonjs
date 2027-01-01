import { runtimeScope } from '../../common/runtime-scope.js';

// Keep ids separately so an error reported after endTrace can still be linked.
const traceIds = new WeakMap<object, string>();

export function bindErrorTrace(event: object, id: string) {
  traceIds.set(event, id);
}

type Incident = { plugin: string; phase: string; category: string; time: number; traceId?: string };
const recent: Incident[] = [];
const codes = new Set([
  'EACCES',
  'EPERM',
  'ENOENT',
  'MODULE_NOT_FOUND',
  'ERR_MODULE_NOT_FOUND',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'EADDRINUSE',
  'ENOTFOUND',
  'ENOSPC',
  'EMFILE'
]);
const phases = new Set([
  'middleware',
  'response',
  'subscribe',
  'route',
  'context',
  'middleware-content',
  'response-content',
  'api',
  'web',
  'koa-router',
  'load',
  'lifecycle',
  'schedule',
  'delivery'
]);

function classify(error: unknown) {
  try {
    if (error && typeof error === 'object') {
      const code = Object.getOwnPropertyDescriptor(error, 'code')?.value;

      if (codes.has(code)) {
        return code as string;
      }
    }
    if (error instanceof TypeError) {
      return 'TypeError';
    }
    if (error instanceof RangeError) {
      return 'RangeError';
    }
    if (error instanceof ReferenceError) {
      return 'ReferenceError';
    }
    if (error instanceof SyntaxError) {
      return 'SyntaxError';
    }
  } catch {
    // An exception can itself be a proxy. Never stringify or retain it.
  }

  return 'Error';
}

export function recordPluginError(plugin: string | undefined, phase: string, error: unknown, event?: object, timeout = false) {
  if (runtimeScope.getStore() || !plugin || typeof plugin !== 'string') {
    return;
  }
  recent.push({
    plugin: plugin.slice(0, 214),
    phase: phases.has(phase) ? phase : 'other',
    category: timeout ? 'ETIMEDOUT' : classify(error),
    time: Date.now(),
    traceId: event ? traceIds.get(event) : undefined
  });
  if (recent.length > 256) {
    recent.shift();
  }
}

type Group = Pick<Incident, 'plugin' | 'phase' | 'category'> & { occurrences: Pick<Incident, 'time' | 'traceId'>[] };
export function pluginErrors(name?: string) {
  const since = Date.now() - 86400000;
  const groups = new Map<string, Group>();
  let remaining = 210000;
  let truncated = recent.length === 256;

  for (let i = recent.length - 1; i >= 0; i--) {
    const { plugin, phase, category, time, traceId } = recent[i];

    if (time < since || (name && plugin !== name)) {
      continue;
    }
    const key = JSON.stringify([plugin, phase, category]);
    const occurrence = { time, traceId };

    remaining -= (groups.has(key) ? 0 : Buffer.byteLength(key) + 80) + 100;
    if (remaining < 0) {
      truncated = true;
      break;
    }
    const group = groups.get(key) ?? { plugin, phase, category, occurrences: [] };

    group.occurrences.push(occurrence);
    groups.set(key, group);
  }

  return { groups: [...groups.values()], truncated };
}

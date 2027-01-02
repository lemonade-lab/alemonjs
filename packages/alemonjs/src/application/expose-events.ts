import Denque from 'denque';
import { randomUUID } from 'node:crypto';
import { runtimeExecution, runtimeNow, runtimeScope, scopedSet } from '../common/runtime-scope.js';
import type { ExposeEvent, ExposeEventDescriptor, ExposeEventFilter, ExposeEventMeta, ExposeProvideConfig } from '../types/expose/index.js';
import { assertExposeSchema, freezeExposeSnapshot, snapshotExposeValue, validateExposeValue } from './expose-schema.js';
import { withAppContext } from './runtime/app-context.js';
import { withoutEventContext } from './runtime/hook-event-context.js';

type Entry = { appName: string; config: ExposeProvideConfig; active: boolean };
type EventCallback = (event: ExposeEvent) => unknown;
type Subscription = {
  owner: string;
  filter: ExposeEventFilter;
  callback: EventCallback;
  queue: Denque<{ entry: Entry; event: ExposeEvent }>;
  running: boolean;
};
const subscriptions = scopedSet<Subscription>();

export function prepareEvents(events: ExposeProvideConfig['events']) {
  const result: Record<string, ExposeEventMeta> = Object.create(null);

  if (events === undefined) {
    return result;
  }
  if (!events || typeof events !== 'object' || Array.isArray(events)) {
    throw new Error('Invalid Expose events');
  }
  for (const [key, meta] of Object.entries(events)) {
    if (
      !key
      || !meta
      || typeof meta.description !== 'string'
      || !['public', 'restricted'].includes(meta.visibility)
      || (meta.visibility === 'restricted' ? typeof meta.authorizeSubscribe !== 'function' : meta.authorizeSubscribe !== undefined)
    ) {
      throw new Error('Invalid Expose event declaration');
    }
    const schema = structuredClone(meta.schema);

    assertExposeSchema(schema);
    result[key] = { description: meta.description, schema, visibility: meta.visibility, authorizeSubscribe: meta.authorizeSubscribe };
  }

  return result;
}

function matches(filter: ExposeEventFilter, event: ExposeEventFilter) {
  return (
    (filter.protocol === undefined || filter.protocol === event.protocol)
    && (filter.provider === undefined || filter.provider === event.provider)
    && (filter.event === undefined || filter.event === event.event)
  );
}

function permitted(meta: ExposeEventMeta, callerApp: string | undefined, key: { provider: string; protocol: string; event: string }, data?: unknown) {
  if (meta.visibility === 'public') {
    return true;
  }
  if (!callerApp) {
    return false;
  }
  try {
    const result = withAppContext(key.provider, () => withoutEventContext(() => meta.authorizeSubscribe({ callerApp, ...key }, data)));

    if (typeof result !== 'boolean') {
      void Promise.resolve(result).catch(() => undefined);

      return false;
    }

    return result;
  } catch {
    return false;
  }
}

export function describeEvents(entry: Entry, filter: ExposeEventFilter, owner?: string): ExposeEventDescriptor[] {
  return Object.entries(entry.config.events ?? {}).flatMap(([event, meta]) => {
    const key = { protocol: entry.config.name, provider: entry.appName, event };

    if (!matches(filter, key) || !permitted(meta, owner, key)) {
      return [];
    }

    return [{ ...key, version: entry.config.version, description: meta.description, visibility: meta.visibility, schema: structuredClone(meta.schema) }];
  });
}

function remove(sub: Subscription) {
  sub.queue.clear();
  subscriptions.delete(sub);
}
export function disposeEvents(owner?: string) {
  for (const sub of subscriptions) {
    if (owner === undefined || sub.owner === owner) {
      remove(sub);
    }
  }
}
export function subscribeEvent(owner: string, filter: ExposeEventFilter | string, callback: EventCallback) {
  if (!filter || (typeof filter !== 'string' && (typeof filter !== 'object' || Array.isArray(filter)))) {
    throw new Error('Invalid Expose event filter');
  }
  const normalized = typeof filter === 'string' ? { protocol: filter } : { ...filter };

  if (
    typeof callback !== 'function'
    || Object.entries(normalized).some(([key, value]) => !['protocol', 'provider', 'event'].includes(key) || typeof value !== 'string' || !value)
  ) {
    throw new Error('Invalid Expose event subscription');
  }
  const sub: Subscription = { owner, filter: normalized, callback, queue: new Denque(), running: false };

  subscriptions.add(sub);

  const scope = runtimeScope.getStore();

  return () => {
    if (!scope?.disposed) {
      runtimeScope.run(scope, () => remove(sub));
    }
  };
}

// Dispatch outside the publishing message, including its next(), player and Expose call context.
async function drain(sub: Subscription) {
  try {
    while (sub.queue.length && !runtimeScope.getStore()?.disposed) {
      const { entry, event } = sub.queue.shift();

      if (!entry.active) {
        continue;
      }
      const meta = entry.config.events[event.event];

      try {
        if (meta.visibility !== 'public') {
          const { protocol, provider, event: name } = event;
          const allowed = permitted(meta, sub.owner, { protocol, provider, event: name }, event.data);

          if (allowed !== true || !entry.active || !subscriptions.has(sub)) {
            continue;
          }
        }
        await withAppContext(sub.owner, () => sub.callback(event));
      } catch {
        process.emitWarning('Expose event delivery failed', { code: 'EXPOSE_DELIVERY' });
      }
    }
  } finally {
    sub.running = false;
  }
}

export function publishEvent(entry: Entry, name: string, payload: unknown, trace: Pick<ExposeEvent, 'correlationId' | 'causationId'>) {
  const meta = entry.config.events?.[name];

  if (!meta) {
    throw new Error('Unknown Expose event');
  }
  const data = snapshotExposeValue(payload);

  if (validateExposeValue(meta.schema, data)) {
    throw new Error('Invalid Expose event payload');
  }
  const event: ExposeEvent = freezeExposeSnapshot({
    id: randomUUID(),
    protocol: entry.config.name,
    provider: entry.appName,
    event: name,
    version: entry.config.version,
    timestamp: runtimeNow(),
    data,
    ...trace
  });
  let queued = 0;
  let dropped = 0;

  for (const sub of subscriptions) {
    if (!matches(sub.filter, event)) {
      continue;
    }
    if (sub.queue.length >= 128) {
      dropped++;
      continue;
    }
    sub.queue.push({ entry, event });
    queued++;
    if (sub.running) {
      continue;
    }
    sub.running = true;
    runtimeExecution.run(undefined, () => withoutEventContext(() => queueMicrotask(() => void drain(sub))));
  }

  return { id: event.id, queued, dropped };
}

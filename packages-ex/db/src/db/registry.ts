import { instanceName } from '../config';

export async function settleClosures(operations: Promise<void>[]) {
  const failures = (await Promise.allSettled(operations)).filter(result => result.status === 'rejected');
  if (failures.length)
    throw new AggregateError(
      failures.map(result => result.reason),
      '部分数据库连接关闭失败'
    );
}

// Keep both registries blocked until the slower half of a combined shutdown finishes.
const shutdowns = new Map<string | symbol, Promise<void>>();
export const allInstances = Symbol('all');

export function shutdown(key: string | symbol, start: () => Promise<void>[]) {
  const pending = shutdowns.get(key);
  if (pending) return pending;
  const task = settleClosures(start()).finally(() => shutdowns.delete(key));
  shutdowns.set(key, task);
  return task;
}

// Factories return clients synchronously. Only publish a fully constructed client.
export function registry<T>(getDefault: () => T, setDefault: (client: T | null) => void, dispose: (client: T) => Promise<void>) {
  const clients = new Map<string, T>();
  const creating = new Set<string>();
  const closing = new Map<string, Promise<void>>();
  let draining: Promise<void> | undefined;

  function peek(name?: string) {
    return name === undefined ? getDefault() : clients.get(instanceName(name));
  }

  function unavailable(name?: string) {
    return draining || closing.has(name) || shutdowns.has(name) || shutdowns.has(allInstances);
  }

  function discard(name: string | undefined, client: T) {
    if (peek(name) !== client) return;
    if (name === undefined) setDefault(null);
    else clients.delete(name);
  }

  function get(name: string | undefined, create: () => T) {
    if (unavailable(name)) throw new Error('数据库实例正在关闭');
    if (creating.has(name)) throw new Error('数据库实例正在初始化');
    const existing = peek(name);
    if (existing) return existing;
    creating.add(name);
    try {
      const client = create();
      if (name === undefined) setDefault(client);
      else clients.set(name, client);
      return client;
    } finally {
      creating.delete(name);
    }
  }

  function close(name?: string): Promise<void> {
    const pending = closing.get(name);
    if (pending) return pending;
    if (creating.has(name)) return Promise.reject(new Error('数据库实例正在初始化'));
    const client = peek(name);
    if (!client) return Promise.resolve();
    const task = Promise.resolve()
      .then(() => dispose(client))
      .finally(() => {
        discard(name, client);
        closing.delete(name);
      });
    closing.set(name, task);
    return task;
  }

  function closeAll() {
    if (!draining) {
      draining = settleClosures([...new Set([undefined, ...clients.keys(), ...closing.keys()])].map(close)).finally(() => {
        draining = undefined;
      });
    }
    return draining;
  }

  return { get, peek: (name?: string) => (unavailable(name) ? undefined : peek(name)), discard, close, closeAll };
}

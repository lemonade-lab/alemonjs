import Queue from 'yocto-queue';
import { KVStoreError, type Kind, type Backend } from './backend.js';
export function serialQueue() {
  const tails = new Map<string, Promise<void>>();
  return async function enqueue<T>(key: string, task: () => Promise<T>) {
    const result = (tails.get(key) ?? Promise.resolve()).then(task);
    const tail = result.then(
      () => {},
      () => {}
    );
    tails.set(key, tail);
    try {
      return await result;
    } finally {
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}

// Keep waiters separate from the running callback. A hung callback cannot
// retain queued work after this generation of the client has closed.
type Waiter = { resume: () => void; reject: (reason: Error) => void };
class UpdateQueue {
  private closed = false;
  private readonly keys = new Map<string, Queue<Waiter>>();
  readonly schedule = async <T>(key: string, task: () => Promise<T>) => {
    if (this.closed) throw new KVStoreError('CLOSED');
    const current = this.keys.get(key);
    if (current) await new Promise<void>((resume, reject) => current.enqueue({ resume, reject }));
    else this.keys.set(key, new Queue<Waiter>());
    if (this.closed) throw new KVStoreError('CLOSED');
    try {
      return await task();
    } finally {
      const next = this.keys.get(key)?.dequeue();
      if (next) next.resume();
      else this.keys.delete(key);
    }
  };
  close() {
    this.closed = true;
    for (const waiters of this.keys.values()) for (const waiter of waiters) waiter.reject(new KVStoreError('CLOSED'));
    this.keys.clear();
  }
}

const queues = new WeakMap<object, UpdateQueue>();
const bindings = new Map<string, { driver: string; ttl: number; schedule: Backend['schedule'] }>();
export function bindBackend(kind: Kind, id: string | undefined, driver: string, ttl: number, create: () => Backend) {
  const key = kind + ':' + (id ?? '');
  const old = bindings.get(key);
  if (old && (old.driver !== driver || old.ttl !== ttl)) throw new Error(kind + ' 配置已变更，请先关闭实例');
  const backend = create();
  bindings.set(key, { driver, ttl, schedule: backend.schedule });
  return backend;
}
export function updatesFor(client: object) {
  let queue = queues.get(client);
  if (!queue) {
    queue = new UpdateQueue();
    queues.set(client, queue);
  }
  return queue.schedule;
}
export function releaseUpdates(client: object) {
  const queue = queues.get(client);
  if (!queue) return;
  queue.close();
  queues.delete(client);
  for (const [key, binding] of bindings) if (binding.schedule === queue.schedule) bindings.delete(key);
}

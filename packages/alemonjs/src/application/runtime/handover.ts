import { scopedMap } from '../../common/runtime-scope.js';
import { AsyncResource } from 'node:async_hooks';

type Waiting = { deadline: number; key: string; id: string; run: (done: () => void) => void; timer: ReturnType<typeof setTimeout> };
type Gate = { commands: Set<string>; queue: Waiting[]; busy: Set<string>; depth: number; ready: boolean; ids: Set<string> };
const gates = scopedMap<string, Gate>();
const stats = scopedMap<string, { queued: number; dispatched: number; expired: number; rejected: number }>();
export const handovers = () => [...stats].map(([name, values]) => ({ name, ...values, pending: gates.get(name)?.queue.length || 0 }));
function drain(name: string, g: Gate) {
  if (g.depth) return;
  const s = stats.get(name);
  if (!g.ready) {
    for (const w of g.queue) clearTimeout(w.timer);
    s.rejected += g.queue.length;
    g.queue.length = 0;
  }
  while (g.busy.size < 5) {
    const index = g.queue.findIndex(w => !g.busy.has(w.key));
    if (index === -1) break;
    const [w] = g.queue.splice(index, 1);
    clearTimeout(w.timer);
    if (performance.now() >= w.deadline) {
      s.expired++;
      continue;
    }
    g.busy.add(w.key);
    s.dispatched++;
    let ended = false;
    const done = () => {
      if (ended) return;
      ended = true;
      g.busy.delete(w.key);
      queueMicrotask(() => drain(name, g));
    };
    try {
      w.run(done);
    } catch {
      done();
    }
  }
  if (!g.queue.length && !g.busy.size && gates.get(name) === g) gates.delete(name);
}
export function beginHandover(name: string, commands?: readonly string[]) {
  let gate = gates.get(name);
  if (!gate) {
    if (!Array.isArray(commands) || !commands.length) return (_ready: boolean) => {};
    gate = { commands: new Set(commands), queue: [], busy: new Set(), depth: 0, ready: false, ids: new Set() };
    gates.set(name, gate);
    if (!stats.has(name)) stats.set(name, { queued: 0, dispatched: 0, expired: 0, rejected: 0 });
  }
  const g = gate;
  g.depth++;
  let closed = false;
  return (ready: boolean) => {
    if (closed) return;
    closed = true;
    g.ready = ready;
    g.depth--;
    drain(name, g);
  };
}
export function bufferMessage(event: any, run: Waiting['run']) {
  if (!gates.size || !event.MessageId || !event.MessageText) return false;
  const candidates = [...gates].filter(([, g]) => g.commands.has(event.MessageText));
  if (candidates.length !== 1) return false;
  const [name, g] = candidates[0];
  const key = JSON.stringify([
    event.Platform,
    event.BotId,
    event.name,
    event.IsPrivate || event.name === 'private.message.create' ? event.UserId : event.Target?.targetId ?? event.ChannelId ?? event.UserId
  ]);
  const id = JSON.stringify([key, event.MessageId]);
  const s = stats.get(name);
  if (
    g.ids.has(id) ||
    g.ids.size >= 500 ||
    g.queue.filter(w => w.key === key).length >= 30 ||
    [...gates.values()].reduce((n, x) => n + x.queue.length, 0) >= 3000
  ) {
    s.rejected++;
    return true;
  }
  const w: Waiting = {
    deadline: performance.now() + 15000,
    key,
    id,
    run: AsyncResource.bind(run),
    timer: setTimeout(() => {
      const index = g.queue.indexOf(w);
      if (index >= 0) {
        g.queue.splice(index, 1);
        s.expired++;
        drain(name, g);
      }
    }, 15000)
  };
  w.timer.unref();
  g.ids.add(id);
  g.queue.push(w);
  s.queued++;
  drain(name, g);
  return true;
}

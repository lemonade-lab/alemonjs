import { AsyncResource } from 'node:async_hooks';
import { runtimeScope, scopedResource } from '../../common/runtime-scope.js';

type Waiting = {
  deadline: number;
  key: string;
  id: string;
  run: (done: () => void) => void | Promise<void>;
  timer: ReturnType<typeof setTimeout>;
};
type Stats = { queued: number; dispatched: number; expired: number; rejected: number };
type Gate = {
  name: string;
  commands: Set<string>;
  queue: Map<string, Waiting>;
  counts: Map<string, number>;
  busy: Set<string>;
  ids: Set<string>;
  depth: number;
  ready: boolean;
  draining: boolean;
  stats: Stats;
};

function createState() {
  const gates = new Map<string, Gate>();
  const commands = new Map<string, Set<Gate>>();

  runtimeScope.getStore()?.cleanups.add(() => {
    for (const gate of gates.values()) {
      for (const item of gate.queue.values()) { clearTimeout(item.timer); }
      gate.queue.clear();
    }
    gates.clear();
    commands.clear();
  });

  return { gates, commands, stats: new Map<string, Stats>(), pending: 0 };
}
type State = ReturnType<typeof createState>;
const resource = Symbol();
const fallback = createState();
const state = () => scopedResource(resource, createState, fallback);

export function handovers() {
  const { gates, stats } = state();

  return [...stats].map(([name, values]) => ({ name, ...values, pending: gates.get(name)?.queue.size || 0 }));
}

// IDs stay reserved for the entire handover, even after expiry or dispatch.
function dequeue(store: State, g: Gate, item: Waiting) {
  if (!g.queue.delete(item.id)) { return false; }
  clearTimeout(item.timer);
  store.pending--;
  const remaining = g.counts.get(item.key) - 1;

  if (remaining) { g.counts.set(item.key, remaining); } else { g.counts.delete(item.key); }

  return true;
}

function setCommands(store: State, gate: Gate, commands: readonly string[]) {
  const next = new Set(commands);

  for (const command of gate.commands) {
    if (next.has(command)) { continue; }
    const matches = store.commands.get(command);

    matches.delete(gate);
    if (!matches.size) { store.commands.delete(command); }
  }
  for (const command of next) {
    if (gate.commands.has(command)) { continue; }
    const matches = store.commands.get(command) ?? new Set<Gate>();

    matches.add(gate);
    store.commands.set(command, matches);
  }
  gate.commands = next;
}

function drain(store: State, g: Gate) {
  if (g.depth || g.draining || store.gates.get(g.name) !== g) { return; }
  g.draining = true;
  try {
    while (!g.depth && g.queue.size) {
      if (!g.ready) {
        g.stats.rejected += g.queue.size;
        for (const item of g.queue.values()) { dequeue(store, g, item); }
        break;
      }
      if (g.busy.size >= 5) { break; }
      // Only busy sessions may precede the oldest eligible item (at most 4 * 30).
      let w: Waiting | undefined;

      for (const item of g.queue.values()) {
        if (!g.busy.has(item.key)) {
          w = item;
          break;
        }
      }
      if (!w) { break; }
      dequeue(store, g, w);
      if (performance.now() >= w.deadline) {
        g.stats.expired++;
        continue;
      }
      g.busy.add(w.key);
      g.stats.dispatched++;
      let ended = false;
      const done = () => {
        if (ended) { return; }
        ended = true;
        g.busy.delete(w.key);
        if (!g.draining) { queueMicrotask(() => drain(store, g)); }
      };

      try {
        const task = w.run(done);

        // Callback dispatchers signal trace completion. Promise dispatchers
        // can also settle directly, including after a previous done().
        if (task && typeof task.then === 'function') { void task.then(done, done); }
      } catch {
        done();
      }
    }
  } finally {
    g.draining = false;
  }
  if (!g.depth && !g.queue.size && !g.busy.size && store.gates.get(g.name) === g) {
    store.gates.delete(g.name);
    setCommands(store, g, []);
  }
}

export function beginHandover(name: string, commands?: readonly string[]) {
  const store = state();
  let gate = store.gates.get(name);

  if (!gate) {
    if (!Array.isArray(commands) || !commands.length) { return (_ready: boolean) => {}; }
    const stats = store.stats.get(name) ?? { queued: 0, dispatched: 0, expired: 0, rejected: 0 };

    store.stats.set(name, stats);
    gate = {
      name, commands: new Set(), queue: new Map(), counts: new Map(), busy: new Set(),
      ids: new Set(), depth: 0, ready: false, draining: false, stats
    };
    store.gates.set(name, gate);
  }
  // A previous reload may still be draining. Only the outer operation
  // supplies the current command list, including an explicit empty list.
  if (!gate.depth && Array.isArray(commands)) { setCommands(store, gate, commands); }
  const g = gate;

  g.depth++;
  let closed = false;

  return (ready: boolean) => {
    if (closed) { return; }
    closed = true;
    g.ready = ready;
    g.depth--;
    drain(store, g);
  };
}

export function bufferMessage(event: any, run: Waiting['run']) {
  const store = state();

  if (!store.gates.size || !event.MessageId || !event.MessageText) { return false; }
  const matches = store.commands.get(event.MessageText);

  if (matches?.size !== 1) { return false; }
  const g = matches.values().next().value as Gate;
  const key = JSON.stringify([
    event.Platform,
    event.BotId,
    event.name,
    event.IsPrivate || event.name === 'private.message.create' ? event.UserId : event.Target?.targetId ?? event.ChannelId ?? event.UserId
  ]);
  const id = JSON.stringify([key, event.MessageId]);
  const count = g.counts.get(key) ?? 0;

  if (g.ids.has(id) || g.ids.size >= 500 || count >= 30 || store.pending >= 3000) {
    g.stats.rejected++;

    return true;
  }
  const w: Waiting = {
    deadline: performance.now() + 15000,
    key,
    id,
    run: AsyncResource.bind(run),
    timer: setTimeout(() => {
      if (dequeue(store, g, w)) {
        g.stats.expired++;
        drain(store, g);
      }
    }, 15000)
  };

  w.timer.unref();
  g.ids.add(id);
  g.queue.set(id, w);
  g.counts.set(key, count + 1);
  store.pending++;
  g.stats.queued++;
  drain(store, g);

  return true;
}

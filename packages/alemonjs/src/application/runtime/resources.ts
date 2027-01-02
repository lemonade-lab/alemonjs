import { currentAppContext } from './app-context.js';
import { scopedMap } from '../../common/runtime-scope.js';
import { getAppGeneration } from './load-modules/app-import.js';

type Release = () => unknown;
type Entry = { kind: string; release: Release };
const owned = scopedMap<string, Set<Entry>>();
const closing = scopedMap<string, boolean>();
const totals = scopedMap<string, number>();

/** Register a plugin-owned handle. The returned release function can also be awaited early. */
export function trackResource<T>(resource: T, dispose: (resource: T) => unknown, kind = 'custom') {
  const context = currentAppContext();
  const name = context?.name;

  if (!name || closing.has(name) || context.generation !== getAppGeneration(name)) { throw new Error('资源必须在当前插件生命周期内登记'); }
  if (typeof dispose !== 'function' || !kind || kind.length > 64) { throw new TypeError('资源类型或释放函数无效'); }
  const set = owned.get(name) ?? new Set<Entry>();

  owned.set(name, set);
  let running: Promise<void> | undefined;
  const release = (): Promise<void> => {
    if (!set.has(entry)) { return Promise.resolve(); }

    return (running ??= Promise.resolve()
      .then(() => dispose(resource))
      .then(() => {
        set.delete(entry);
        totals.set(name, (totals.get(name) ?? 0) + 1);
      })
      .finally(() => {
        running = undefined;
      }));
  };
  const entry = { kind, release };

  set.add(entry);

  return release;
}
export async function releaseResources(name: string) {
  closing.set(name, true);
  const set = owned.get(name);

  for (const item of [...(set ?? [])].reverse()) {
    try {
      await item.release();
    } catch {
      /* Retain the handle for explicit retry. */
    }
  }
  if (set?.size) { throw new Error(name + ' 有未释放资源，已阻止重新挂载'); }
  owned.delete(name);
}
export function openResources(name: string) {
  if (closing.has(name) && owned.get(name)?.size) { throw new Error(name + ' 仍有未释放资源'); }
  closing.delete(name);
}
export function resourceReport() {
  return [...new Set([...totals.keys(), ...owned.keys()])].map(name => {
    const items = [...(owned.get(name) ?? [])];

    return {
      name,
      count: items.length,
      released: totals.get(name) ?? 0,
      residual: closing.has(name) ? items.length : 0,
      kinds: [...new Set(items.map(i => i.kind))]
    };
  });
}

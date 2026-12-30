import type { MediaCapability } from '../types/media-resource.js';

/** Only active resource counts govern remote pressure. Byte and message limits are unrelated. */
export function mediaGCPolicy(capability?: MediaCapability) {
  const max = capability?.maxItems;
  const known = Number.isSafeInteger(max) && max >= 0;
  const safe = capability?.upload === true && capability.delete === true && capability.unlimitedItems !== true;
  const remote = !safe || max === 0 || (max !== undefined && !known) ? 'off' : known ? 'pressure' : 'adaptive';

  return { remote, maxItems: known ? max : undefined, expiration: capability?.expiration } as const;
}

/** Ephemeral receipts never go to disk. One unreferenced timer per cache, even for long TTLs. */
export class MediaReceiptCache<R extends { expiresAt?: number }> {
  readonly #entries = new Map<string, R>();
  #timer?: NodeJS.Timeout;
  #deadline = Infinity;

  get(key: string) {
    const entry = this.#entries.get(key);

    if (entry && entry.expiresAt > Date.now()) {
      return entry;
    }
    this.#entries.delete(key);
  }

  set(key: string, entry: R) {
    this.#entries.delete(key);
    const until = entry.expiresAt;

    if (!until || !Number.isFinite(until) || until <= Date.now()) {
      return;
    }
    if (this.#entries.size >= 256) {
      this.#entries.delete(this.#entries.keys().next().value);
    }
    this.#entries.set(key, entry);
    if (until < this.#deadline) {
      this.#schedule(until);
    }
  }

  #schedule(until: number) {
    clearTimeout(this.#timer);
    this.#deadline = until;
    if (until === Infinity) {
      return;
    }
    this.#timer = setTimeout(MediaReceiptCache.#expire, Math.min(2147483647, Math.max(1, until - Date.now())), new WeakRef(this)).unref();
  }

  static #expire<T extends { expiresAt?: number }>(ref: WeakRef<MediaReceiptCache<T>>) {
    const cache = ref.deref();

    if (!cache) {
      return;
    }
    const now = Date.now();
    let next = Infinity;

    for (const [key, value] of cache.#entries) {
      if (value.expiresAt <= now) {
        cache.#entries.delete(key);
      } else {
        next = Math.min(next, value.expiresAt);
      }
    }
    cache.#schedule(next);
  }
}

// Active slots only. Keep the small/unknown-capacity behavior for adapters
// that cannot provide a complete inventory.
export function mediaWatermark(limit: number, used: number, demand: number, emergency = false) {
  const ratio = used / limit;
  const target = emergency || ratio >= 0.95 ? 0.55 : ratio >= 0.85 ? 0.6 : ratio >= 0.75 ? 0.65 : 1;
  const reserve = Math.min(Math.ceil(limit * 0.4), Math.max(1, demand));
  const goal = Math.max(0, Math.min(Math.floor(limit * target), limit - reserve));

  return { goal, deficit: Math.max(0, used - goal), batch: Math.max(1, Math.min(10, Math.ceil(limit / 10))) };
}

import { mediaCapacity } from './media-capacity.js';
import type { MediaCapability } from '../types/media-resource.js';

/** Only active resource counts govern remote pressure. Byte and message limits are unrelated. */
export function mediaGCPolicy(capability?: MediaCapability) {
  const max = capability?.maxItems;
  const known = Number.isSafeInteger(max) && max >= 0;
  const safe = capability?.upload === true && capability.delete === true && capability.unlimitedItems !== true;
  const remote = !safe || max === 0 || (max !== undefined && !known) ? 'off' : known ? 'pressure' : 'adaptive';

  return {
    remote,
    ...(remote === 'pressure' && { capacity: mediaCapacity(max) }),
    maxItems: known ? max : undefined,
    expiration: capability?.expiration
  } as const;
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

// Watermarks refer to the platform limit. Admission separately enforces
// the safety margin, including uploads currently in flight.
export function mediaWatermark(limit: number, used: number, emergency = false) {
  const ratio = used / limit;
  const target = emergency || ratio >= 0.8 ? 0.3 : ratio >= 0.7 ? 0.35 : ratio >= 0.6 ? 0.4 : ratio >= 0.5 ? 0.45 : 1;
  const goal = Math.floor(limit * target);

  return { goal, deficit: Math.max(0, used - goal), batch: Math.max(1, Math.min(10, Math.ceil(limit / 10))) };
}

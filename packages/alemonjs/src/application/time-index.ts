// Updates normally arrive in timestamp order. Keep one node per live key,
// including when an active sender refreshes its window many times.
export class TimeIndex<K> {
  #times = new Map<K, number>();
  #last = -Infinity;
  #unordered = false;

  update(key: K, time: number) {
    if (this.#times.get(key) === time) { return; }
    if (time < this.#last) { this.#unordered = true; }
    this.#last = time;
    this.#times.delete(key);
    this.#times.set(key, time);
  }

  delete(key: K) {
    this.#times.delete(key);
  }

  clear() {
    this.#times.clear();
    this.#last = -Infinity;
    this.#unordered = false;
  }

  expire(due: (time: number) => boolean, remove: (key: K) => void, budget = Infinity) {
    // Wall-clock adjustments and test clocks can move backwards.
    if (this.#unordered) {
      const ordered = [...this.#times].sort((a, b) => a[1] - b[1]);

      this.#times = new Map(ordered);
      this.#last = ordered.at(-1)?.[1] ?? -Infinity;
      this.#unordered = false;
    }
    for (const [key, time] of this.#times) {
      if (!due(time)) { break; }
      if (budget-- <= 0) { return false; }
      this.#times.delete(key);
      remove(key);
    }

    return true;
  }
}

// Preserve Map insertion order for capacity eviction independently of expiry.
export class TimedMap<K, V> extends Map<K, V> {
  #index = new TimeIndex<K>();

  #timestamp: (value: V) => number;

  constructor(timestamp: (value: V) => number) {
    super();
    this.#timestamp = timestamp;
  }

  override set(key: K, value: V) {
    this.#index.update(key, this.#timestamp(value));

    return super.set(key, value);
  }

  override delete(key: K) {
    this.#index.delete(key);

    return super.delete(key);
  }

  override clear() {
    this.#index.clear();
    super.clear();
  }

  expire(due: (time: number) => boolean, budget?: number) {
    return this.#index.expire(due, key => super.delete(key), budget);
  }
}

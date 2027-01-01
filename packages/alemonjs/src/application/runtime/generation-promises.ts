import { promiseHooks } from 'node:v8';
import { isPromise } from 'node:util/types';

type Release = () => void;
type Lease = { release: Release; generation: string | symbol; others?: Map<string | symbol, Release>; slot: number };

// Keep weak settlement history across reloads. Never add a reaction to a
// caller's Promise: even finally() changes which rejection Node reports.
const states = new WeakMap<object, Lease | true>();
let stop: (() => void) | undefined;
let watched = 0;
// Compatibility mode remembers external promises settled before a callback.
// Scoped mode is for applications returning fresh promises from callbacks.
const scoped = process.env.ALEMON_PROMISE_OBSERVATION === 'scoped';
let collecting = 0;

export function observeResult<T>(runner: () => T, release: Release, generation?: string): T {
  if (!scoped) {
    return trackResult(runner(), release, generation);
  }
  collecting++;
  try {
    return trackResult(runner(), release, generation);
  } finally {
    collecting--;
  }
}

function finish(lease: Lease) {
  watched--;
  lease.release();
  if (lease.others) {
    for (const release of lease.others.values()) {
      release();
    }
  }
}

// A lease contains only generation releases. It must never reference the
// promise, callback or async context, directly or via a closure.
const abandoned = new FinalizationRegistry<Lease>(finish);

// Short-lived tasks usually finish within this turn. Keep a bounded batch
// until the next check phase and register only promises still pending then.
const batch: (object | undefined)[] = [];
const maxBatch = 512;

function registerPending() {
  for (const promise of batch) {
    if (!promise) {
      continue;
    }
    const lease = states.get(promise);

    if (lease && lease !== true) {
      abandoned.register(promise, lease, lease);
      lease.slot = -1;
    }
  }
  batch.length = 0;
}

export function observeGenerationPromises() {
  if (stop) {
    return;
  }
  // Include promises created by synchronous setup before the first callback.
  if (scoped) {
    collecting++;
    queueMicrotask(() => {
      collecting--;
    });
  }
  const disable = promiseHooks.onSettled(promise => {
    if (scoped && !collecting && !watched) {
      return;
    }
    const lease = watched ? states.get(promise) : undefined;

    if (!scoped || collecting || lease) {
      states.set(promise, true);
    }
    if (!lease || lease === true) {
      return;
    }
    if (lease.slot < 0) {
      abandoned.unregister(lease);
    } else {
      batch[lease.slot] = undefined;
    }
    finish(lease);
  });

  stop = () => disable();
}

export function stopObservingGenerationPromises() {
  stop?.();
  stop = undefined;
}

export function trackResult<T>(result: T, release: Release, generation?: string): T {
  if (isPromise(result)) {
    const existing = states.get(result);

    if (existing === true) {
      release();

      return result;
    }
    if (existing) {
      // A shared promise has one settlement, so one hold per version suffices.
      // Never merge anonymous releases or distinct versions of the same app.
      const key = generation ?? Symbol();

      if (existing.generation === key || existing.others?.has(key)) {
        release();
      } else {
        (existing.others ??= new Map()).set(key, release);
      }
    } else {
      if (!batch.length) {
        setImmediate(registerPending).unref();
      }
      if (batch.length >= maxBatch) {
        registerPending();
      }
      states.set(result, { release, generation: generation ?? Symbol(), slot: batch.length });
      batch.push(result);
      watched++;
    }

    return result;
  }
  if (result !== null && (typeof result === 'object' || typeof result === 'function')) {
    let then: unknown;

    try {
      then = Reflect.get(result as object, 'then');
    } catch (error) {
      release();

      return Promise.reject(error) as T;
    }
    if (typeof then === 'function') {
      // Read the getter once. Assimilation handles nested thenables, throws
      // and multiple settlements, and never repeats a lazy operation.
      const promise = Promise.resolve({ then: (resolve, reject) => Reflect.apply(then, result, [resolve, reject]) });

      return trackResult(promise, release, generation) as T;
    }
  }
  release();

  return result;
}

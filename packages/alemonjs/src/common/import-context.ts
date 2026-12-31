import { AsyncLocalStorage } from 'node:async_hooks';

// Node can keep an ESM job's async resources for the process lifetime.
// Borrow request-scoped stores for module evaluation without making the
// cached job an owner of the triggering event or its entire mount graph.
export class ImportContext<T extends object> {
  // AsyncLocalStorage.run may use this.getStore() to save and restore the
  // raw value. A dereferencing override would promote live borrows to strong
  // owners and erase expired mount boundaries on Node 24.
  private readonly storage = new AsyncLocalStorage<T | WeakRef<T> | undefined>();

  run<R>(value: T | undefined, run: () => R): R {
    return this.storage.run(value, run);
  }

  exit<R>(run: () => R): R {
    return this.storage.run(undefined, run);
  }

  getStore(): T | undefined {
    const value = this.storage.getStore();

    return value instanceof WeakRef ? value.deref() : value;
  }

  // An expired borrow still marks a context boundary.
  hasContext(): boolean {
    return this.storage.getStore() !== undefined;
  }

  borrow<R>(run: () => R): R {
    const value = this.storage.getStore();

    return !value || value instanceof WeakRef ? run() : this.storage.run(new WeakRef(value), run);
  }
}

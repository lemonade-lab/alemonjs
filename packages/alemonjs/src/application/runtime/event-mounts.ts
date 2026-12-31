import { ImportContext } from '../../common/import-context.js';
import { captureEventMounts } from './store.js';

const mounts = new ImportContext<ReturnType<typeof captureEventMounts>>();

// One snapshot spans middleware, routes and lazy files. Direct phase calls also get a snapshot.
export function withEventMounts<T>(run: () => T, fresh = false): T {
  return !fresh && mounts.hasContext() ? run() : mounts.run(captureEventMounts(), run);
}

export function withoutEventMounts<T>(run: () => T): T {
  return mounts.exit(run);
}

export function isEventMountCurrent(name?: string): boolean {
  return !name || (mounts.getStore()?.(name) ?? !mounts.hasContext());
}

export const borrowEventMounts = <R>(run: () => R) => mounts.borrow(run);

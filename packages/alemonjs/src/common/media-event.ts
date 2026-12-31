import { ImportContext } from './import-context.js';
import { randomUUID } from 'node:crypto';

type Notify = (action: 'media.resource.releaseScope' | 'media.resource.renewScope') => Promise<unknown>;
export type MediaEvent = {
  id?: string;
  pending: number;
  closed: boolean;
  owners: Map<string, Notify>;
  apps: Set<string>;
  timer?: NodeJS.Timeout;
};

const storage = new ImportContext<MediaEvent>();
const active = new Set<MediaEvent>();

async function finish(scope: MediaEvent) {
  if (scope.closed) {
    return;
  }
  scope.closed = true;
  clearInterval(scope.timer);
  active.delete(scope);
  const owners = [...scope.owners.values()];

  scope.owners.clear();
  scope.apps.clear();
  // The adapter also expires lost releases. Do not delay a completed event
  // for the full transport timeout during shutdown.
  if (owners.length) {
    let timer: NodeJS.Timeout;

    try {
      await Promise.race([
        Promise.allSettled(owners.map(notify => notify('media.resource.releaseScope'))),
        new Promise<void>(done => {
          timer = setTimeout(done, 1000);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}

export function runMediaEvent<T>(runner: () => Promise<T>): Promise<T> {
  const scope: MediaEvent = { pending: 1, closed: false, owners: new Map(), apps: new Set() };

  return storage.run(scope, async () => {
    try {
      return await runner();
    } finally {
      if (!--scope.pending) {
        await finish(scope);
      }
    }
  });
}

export function trackMediaTask<T>(task: T): T {
  const scope = storage.getStore();

  if (!scope || scope.closed || !task || typeof (task as any).then !== 'function') {
    return task;
  }
  scope.pending++;
  const done = () => {
    if (!--scope.pending) {
      void finish(scope);
    }
  };

  void Promise.resolve(task).then(done, done);

  return task;
}

export async function runMediaSend<T>(runner: (scope: MediaEvent) => Promise<T>) {
  // This scope is explicit, so a concurrent/manual upload still uses its
  // event, including when it is called from an adapter callback.
  const scope: MediaEvent = { pending: 0, closed: false, owners: new Map(), apps: new Set() };

  try {
    return await runner(scope);
  } finally {
    await finish(scope);
  }
}

export const currentMediaEventId = () => storage.getStore()?.id;

export function mediaEventId(appName = 'main', scope = storage.getStore()) {
  if (!scope || scope.closed) {
    return;
  }
  active.add(scope);
  scope.apps.add(appName);

  return (scope.id ??= randomUUID());
}

export function acknowledgeMediaScope(id: string, owner: string, notify: Notify, scope = storage.getStore()) {
  if (!scope || scope.closed || scope.id !== id) {
    void notify('media.resource.releaseScope').catch(() => {});

    return;
  }
  scope.owners.set(owner, notify);
  if (scope.timer) {
    return;
  }
  active.add(scope);
  scope.timer = setInterval(() => {
    for (const renew of scope.owners.values()) {
      void renew('media.resource.renewScope').catch(() => {});
    }
  }, 60000).unref();
}

export const withoutMediaEvent = <T>(fn: () => T) => storage.run(undefined, fn);
export const disposeMediaEvents = (app?: string) =>
  Promise.allSettled(
    [...active]
      .filter(scope => {
        if (!app) {
          return true;
        }

        return scope.apps.delete(app) && !scope.apps.size;
      })
      .map(finish)
  );

export const borrowMediaEvent = <R>(run: () => R) => storage.borrow(run);

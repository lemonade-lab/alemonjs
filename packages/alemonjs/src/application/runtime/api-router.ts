import { createApiRouter } from '../api-router/index.js';
import type { RuntimeAppRecord } from './store.js';

type ApiRouter = ReturnType<typeof createApiRouter>['apiRouter'];
// Runtime records are replaced on mount, including same-name reloads and isolated test apps.
const defaults = new WeakMap<RuntimeAppRecord, { entry: string; api: ApiRouter }>();

export function defaultApiRouter(record: RuntimeAppRecord, entry: string) {
  const previous = defaults.get(record);

  if (previous?.entry === entry) {
    return previous.api;
  }
  const api = createApiRouter(entry).apiRouter;

  defaults.set(record, { entry, api });

  return api;
}

export function releaseDefaultApiRouter(record: RuntimeAppRecord | undefined) {
  if (record) {
    defaults.delete(record);
  }
}

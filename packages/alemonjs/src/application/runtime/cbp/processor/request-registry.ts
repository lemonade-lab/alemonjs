import type { Result } from '../../../../common/index.js';
import { timeoutTime } from '../../../../common/cbp/constants.js';
import { translate } from '../../../../common/i18n.js';
import { createResult } from '../../../../common/result.js';
import { ResultCode } from '../../../../common/variable.js';

type Kind = 'action' | 'api';
type Pending = {
  owner: object;
  resolve: (value: Result[] | PromiseLike<Result[]>) => void;
  timer: NodeJS.Timeout;
};
const requests = { action: new Map<string, Pending>(), api: new Map<string, Pending>() };

export const unavailable = () => [createResult(ResultCode.Fail, translate('result.chatbot.client.is.not.available'), null)];

// Removing the record is the single completion point for every outcome.
function take(kind: Kind, id: string, owner: object) {
  const records = requests[kind];
  const record = records.get(id);

  if (record?.owner !== owner) { return; }
  records.delete(id);
  clearTimeout(record.timer);

  return record;
}

export function registerRequest(kind: Kind, id: string, owner: object, resolve: Pending['resolve']) {
  const timer = setTimeout(() => {
    const key = kind === 'action' ? 'result.action.timed.out' : 'result.api.request.timed.out';

    take(kind, id, owner)?.resolve([createResult(ResultCode.Fail, translate(key), null)]);
  }, timeoutTime);

  requests[kind].set(id, { owner, resolve, timer });

  return {
    fail: () => take(kind, id, owner)?.resolve(unavailable()),
    cancel: () => take(kind, id, owner)
  };
}

export function completeRequest(kind: Kind, id: string, owner: object, results: unknown) {
  const key = kind === 'action' ? 'result.action.processing.failed' : 'result.api.processing.failed';

  take(kind, id, owner)?.resolve(Array.isArray(results) ? results : [createResult(ResultCode.Fail, translate(key), null)]);
}

export function disconnectRequests(owner: object) {
  for (const kind of ['action', 'api'] as const) {
    for (const [id, record] of requests[kind]) {
      if (record.owner === owner) { take(kind, id, owner)?.resolve(unavailable()); }
    }
  }
}

// Internal transport fixtures historically access the callback and timeout
// separately, in either order. These views share the same backing records.
function views(kind: Kind) {
  const records = requests[kind];

  return {
    resolves: {
      get size() { return records.size; },
      get: (id: string) => records.get(id)?.resolve,
      has: (id: string) => records.has(id),
      delete(id: string) {
        const record = records.get(id);

        return !!record && !!take(kind, id, record.owner);
      }
    },
    timers: {
      get size() { return records.size; },
      get: (id: string) => records.get(id)?.timer,
      has: (id: string) => records.has(id),
      *values() {
        for (const record of records.values()) { yield record.timer; }
      },
      delete(id: string) {
        const record = records.get(id);

        if (record) { clearTimeout(record.timer); }

        return !!record;
      }
    }
  };
}

export const { resolves: actionRequestResolves, timers: actionRequestTimeouts } = views('action');
export const { resolves: apiRequestResolves, timers: apiRequestTimeouts } = views('api');

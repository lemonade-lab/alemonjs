import type { EventKeys, Events, Next, ResponseRoute } from '../../types/index.js';
import { withEventMounts } from './event-mounts.js';
import { createCallHandler } from './event-processor-callHandler.js';
import { createRouteProcessChildren } from './event-processor-cycleRoute.js';

type Continuation = <T extends EventKeys>(event: Events[T], select: T, next: Next, call: ReturnType<typeof createCallHandler>) => Next;

/** Snapshot the continuation before running user code so a reload cannot split a phase. */
export function createRoutePhase(routes: { readonly value: ResponseRoute[] }, afterRoutes: Continuation, middleware = false) {
  return <T extends EventKeys>(event: Events[T], select: T, next: Next) => {
    withEventMounts(() => {
      const call = createCallHandler(event);
      const resume = afterRoutes(event, select, next, call);
      const process = createRouteProcessChildren(event, select, resume, call, 'route', middleware);

      void process(routes.value, [], resume);
    });
  };
}

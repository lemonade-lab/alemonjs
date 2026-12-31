import type { EventKeys, Events } from '../../types/index.js';
import { runtimeScope } from '../../common/runtime-scope.js';
import { currentAppContext, withAppContext } from './app-context.js';
import { mentionReplayTargets, skipConfiguredEvent } from './event-access.js';
import { listChildrenApps, isRuntimeAppEventReady } from './store.js';

type Handler = (event: Events[EventKeys], select: EventKeys) => { forward?: boolean; run(): Promise<void> } | undefined;
type PanelRuntime = {
  beforeDispatch: Handler;
  beforeResponse: Handler;
  webhookDigest(id: string): Buffer | undefined;
  webhook(id: string, payload: unknown): boolean;
};
let active: { owner?: string; handlers: PanelRuntime } | undefined;

export function registerPanelRuntime(handlers: PanelRuntime) {
  if (active) throw new Error('已有控制台接管运行时');
  const registration = { owner: currentAppContext()?.name, handlers };
  active = registration;
  return () => {
    if (active === registration) active = undefined;
  };
}

export function intercept(stage: 'beforeDispatch' | 'beforeResponse', event: Events[EventKeys], select: EventKeys) {
  const entry = active;
  if (!entry || runtimeScope.getStore() || mentionReplayTargets.has(event)) return;
  const { owner, handlers } = entry;
  if (owner && (!isRuntimeAppEventReady(owner) || skipConfiguredEvent(select, event, owner))) return;
  const result = withAppContext(owner, () => handlers[stage](event, select));
  if (!result) return;
  return {
    forward: stage === 'beforeDispatch' && result.forward,
    run: async () => {
      if (entry === active) await withAppContext(owner, () => result.run());
    }
  };
}

// Bind both credential checks and delivery to the same registration across body reads.
export function openWebhook(id: string) {
  const entry = active;
  if (!entry) return;
  const ready = () => entry === active && (!entry.owner || isRuntimeAppEventReady(entry.owner));
  if (!ready()) return;
  return {
    digest: () => (ready() ? withAppContext(entry.owner, () => entry.handlers.webhookDigest(id)) : undefined),
    receive: (payload: unknown) => ready() && withAppContext(entry.owner, () => entry.handlers.webhook(id, payload))
  };
}

// Bind callbacks to their declaring plugin without exposing the application registry.
export function panelActions() {
  return listChildrenApps().flatMap(child => {
    if (!isRuntimeAppEventReady(child.name)) return [];
    return Object.entries(child.register?.consoleActions ?? {}).flatMap(([key, action]) => {
      if (typeof action?.run !== 'function') return [];
      const run: typeof action.run = (...args) => withAppContext(child.name, () => action.run(...args));
      return [{ app: child.name, key, action: { ...action, run } }];
    });
  });
}

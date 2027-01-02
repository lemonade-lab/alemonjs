import { withAppContext } from './app-context.js';
import { listChildrenApps, isRuntimeAppEventReady } from './store.js';

// Bind callbacks to their declaring plugin without exposing the application registry.
export function panelActions() {
  return listChildrenApps().flatMap(child => {
    if (!isRuntimeAppEventReady(child.name)) { return []; }

    return Object.entries(child.register?.consoleActions ?? {}).flatMap(([key, action]) => {
      if (typeof action?.run !== 'function') { return []; }
      const run: typeof action.run = (...args) => withAppContext(child.name, () => action.run(...args));

      return [{ app: child.name, key, action: { ...action, run } }];
    });
  });
}

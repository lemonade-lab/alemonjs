import { recordPluginError } from './plugin-errors.js';
import { finishCommand } from './console/command-controls.js';
import { traceCommand, traceStep } from './console/traces.js';
import { trackRuntimeTask } from '../../common/runtime-scope.js';
import type { CommandFinishedContext } from '../../types/index.js';
import { disposeMediaEvents } from '../../common/media-event.js';
import { borrowImportContext } from './hook-event-context.js';
import { withAppContext } from './app-context.js';
import { getRuntimeCore, isRuntimeAppEventReady, listChildrenApps } from './store.js';
import { blockedBeforeDispatch, skipConfiguredEvent } from './event-access.js';

import { showErrorModule } from '../../common/utils.js';
import type { EventFinishedContext, EventStartContext, HttpErrorContext, StoreChildrenApp, RuntimeStatusChangeContext } from '../../types/index.js';

const swallowLifecycleError = (error: unknown) => {
  showErrorModule(error instanceof Error ? error : new Error(typeof error === 'string' ? error : 'Unknown lifecycle error'));
};

const getChildrenApps = (): StoreChildrenApp[] => {
  return listChildrenApps();
};

const getChildrenApp = (name: string): StoreChildrenApp | null => {
  return getRuntimeCore()?.storeChildrenApp?.[name] ?? null;
};

export const dispatchEventStart = async (context: EventStartContext) => {
  const apps = getChildrenApps();

  for (const app of apps) {
    if (!isRuntimeAppEventReady(app.name) || skipConfiguredEvent(context.name, context.event, app.name)) {
      continue;
    }
    try {
      await withAppContext(app.name, () => app.cycle?.onEventStart?.(context));
    } catch (error) {
      recordPluginError(app.name, 'lifecycle', error, context.event);
      swallowLifecycleError(error);
    }
  }
};

export const dispatchEventFinished = async (context: EventFinishedContext) => {
  if (blockedBeforeDispatch.has(context.event)) {
    return;
  }

  const apps = getChildrenApps();

  for (const app of apps) {
    if (!isRuntimeAppEventReady(app.name) || skipConfiguredEvent(context.name, context.event, app.name)) {
      continue;
    }
    try {
      await withAppContext(app.name, () => app.cycle?.onEventFinished?.(context));
    } catch (error) {
      recordPluginError(app.name, 'lifecycle', error, context.event);
      swallowLifecycleError(error);
    }
  }
};

export const dispatchHttpError = async (context: HttpErrorContext): Promise<boolean> => {
  const app = getChildrenApp(context.appName);

  recordPluginError(context.appName, context.kind, context.error);
  const handler = app?.cycle?.onHttpError;

  if (!handler) {
    return false;
  }

  try {
    const result = await withAppContext(context.appName, () => handler(context));

    return result === 'handled';
  } catch (error) {
    recordPluginError(context.appName, 'lifecycle', error);
    swallowLifecycleError(error);

    return false;
  }
};

// Status changes and disposal can also run outside the package loader.
const runLifecycle = <T>(name: string, run: () => T) => borrowImportContext(() => withAppContext(name, run));

export const dispatchRuntimeStatusChange = async (context: RuntimeStatusChangeContext) => {
  const app = getChildrenApp(context.appName);
  const handler = app?.cycle?.onRuntimeStatusChange;

  if (!handler) {
    return;
  }

  try {
    await runLifecycle(context.appName, () => handler(context));
  } catch (error) {
    recordPluginError(context.appName, 'lifecycle', error);
    swallowLifecycleError(error);
  }
};

export const dispatchAppReady = async (appName: string, store: { response: any[]; responseMiddleware: { [key: string]: any }; middleware: any[] }) => {
  const app = getChildrenApp(appName);
  const handler = app?.cycle?.onReady;

  if (handler) { await runLifecycle(appName, () => handler(store)); }
  const probe = app?.cycle?.onHealthCheck;

  if (probe && (await runLifecycle(appName, () => probe.call(app.cycle))) !== true) {
    throw new Error('插件启动业务检查未通过');
  }
};

export const dispatchAppDispose = async (appName: string, error?: unknown, cycle = getChildrenApp(appName)?.cycle) => {
  await borrowImportContext(() => disposeMediaEvents(appName));
  for (const handler of [cycle?.onDispose, cycle?.unMounted]) {
    try {
      await runLifecycle(appName, () => handler?.call(cycle, error));
    } catch (disposeError) {
      recordPluginError(appName, 'lifecycle', disposeError);
      swallowLifecycleError(disposeError);
    }
  }
};

export const dispatchDisposeAllApps = async (error?: unknown) => {
  const apps = getChildrenApps();

  for (const app of apps) {
    await dispatchAppDispose(app.name, error);
  }
};

// DSL commands also accept partial events. Only look up their object identity.
const blockedCommands: Pick<WeakSet<object>, 'has'> = blockedBeforeDispatch;

export function reportCommand(
  event: Record<string, any>,
  name: unknown,
  app: string,
  kind: CommandFinishedContext['kind'],
  command: string,
  outcome: CommandFinishedContext['outcome']
) {
  const id = JSON.stringify([app, kind, command]);

  finishCommand(event, id, outcome);
  if (outcome === 'completed') { traceCommand(event, id); }
  traceStep(event, outcome === 'denied' ? '权限拒绝' : outcome === 'failed' ? '指令异常' : '指令完成', app);
  if ((name !== 'message.create' && name !== 'private.message.create') || !event.Platform || !event.BotId || event.IsBot || blockedCommands.has(event)) { return; }
  const record: CommandFinishedContext = {
    platform: String(event.Platform),
    botId: String(event.BotId),
    scope: name === 'private.message.create' ? 'private' : 'group',
    app,
    kind,
    command,
    outcome
  };

  for (const observer of getChildrenApps()) {
    const callback = observer.cycle?.onCommandFinished;

    if (!callback || !isRuntimeAppEventReady(observer.name) || skipConfiguredEvent(name, event as any, observer.name)) { continue; }
    void trackRuntimeTask(
      Promise.resolve()
        .then(() => withAppContext(observer.name, () => callback({ ...record })))
        .catch(error => {
          recordPluginError(observer.name, 'lifecycle', error, event);
          swallowLifecycleError(error);
        })
    );
  }
}

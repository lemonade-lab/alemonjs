import { markPhase } from './health.js';
import { releaseResources } from './resources.js';
import { startOperations, stopOperations } from './console/operations.js';
import { exclusiveOperations } from './console/api.js';
import { disposeMediaEvents } from '../../common/media-event.js';
import { mediaStorage } from '../media-storage.js';
import '../define-children.js';
import '../define-response.js';
import '../define-middleware.js';
import '../define-router.js';
import '../format/message-api.js';
import './event-response.js';
import './event-middleware.js';
import './event-utils.js';
import './event-group.js';
import { cbpClient } from './cbp/index.js';
import { loadModels } from './load-modules/load.js';
import { defaultPort } from '../../common/variable.js';
import { startRuntimeControl } from './runtime-control.js';
import { listRuntimeApps, disposeAllRuntimeApps } from './store.js';
import { drainTasks, scheduleCancelByApp, unregisterAppDir } from './schedule-store.js';
import { dispatchDisposeAllApps } from './lifecycle-callbacks.js';
import { clearActiveContexts } from './context-registry.js';

global.__client_loaded = true;

let runtimeDisposed = false;
let runtimeStarted = false;

export const disposeClientRuntime = async () => {
  if (runtimeDisposed) {
    return;
  }
  runtimeDisposed = true;
  markPhase('stopping');
  closeControl?.();
  stopOperations();
  await Promise.all(listRuntimeApps().map(app => drainTasks(app.name)));
  await dispatchDisposeAllApps();
  await disposeMediaEvents();
  clearActiveContexts();
  const apps = disposeAllRuntimeApps();

  await Promise.allSettled(apps.map(app => releaseResources(app.name)));
  apps.forEach(app => {
    scheduleCancelByApp(app.name);
    unregisterAppDir(app.name);
  });
};

let closeControl: () => void;

const main = (): Promise<void> => {
  return new Promise(resolve => {
    const login = process.env.login ?? '';
    const platform = process.env.platform ?? '';
    const url = process.env.url ?? '';
    const port = process.env.port ?? defaultPort;
    const isFullReceive = process.env.is_full_receive === 'true' || process.env.is_full_receive === '1';

    if (!login && !platform && url) {
      logger.info(`[Connecting to CBP server at ${url}]`);
      cbpClient(url, { open: resolve });
    } else {
      cbpClient(`http://127.0.0.1:${port}`, { isFullReceive, open: resolve });
    }
  });
};

export const startClientRuntime = async () => {
  if (runtimeStarted) {
    return;
  }

  runtimeStarted = true;
  runtimeDisposed = false;
  // open 在 transport_ready 发出后触发，避免业务初始化阻塞通讯层握手。
  await main();
  if (runtimeDisposed) {
    return;
  }
  mediaStorage(true);
  closeControl = startRuntimeControl();
  await loadModels();
  if (!runtimeDisposed) {
    startOperations(exclusiveOperations);
    markPhase('ready');
  }

  if (process.send) {
    process.send({ type: 'app_ready', protocolVersion: 'v2' });
  }
};

import { disposeMediaEvents } from '../../common/media-event.js';
import { mediaStorage } from '../media-storage.js';
import { startFlows, stopFlows } from './console/workflow.js';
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
import { createServer } from './http-server.js';
import { disposeAllRuntimeApps } from './store.js';
import { scheduleCancelByApp, unregisterAppDir } from './schedule-store.js';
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
  stopFlows();
  await dispatchDisposeAllApps();
  await disposeMediaEvents();
  clearActiveContexts();
  const apps = disposeAllRuntimeApps();

  apps.forEach(app => {
    scheduleCancelByApp(app.name);
    unregisterAppDir(app.name);
  });
};

const mainServer = () => {
  const port = process.env.serverPort;

  if (!port) {
    return;
  }
  createServer(port, actualPort => {
    process.env._serverPort = String(actualPort);
    if (typeof process.send === 'function') {
      process.send({ type: 'server_ready', port: actualPort, protocolVersion: 'v2' });
    }
    const httpURL = `http://127.0.0.1:${actualPort}`;

    logger.info(`应用服务器: ${httpURL}`);
  });
};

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
  mainServer();
  await loadModels();
  if (!runtimeDisposed) {
    startFlows();
  }

  if (process.send) {
    process.send({ type: 'app_ready', protocolVersion: 'v2' });
  }
};

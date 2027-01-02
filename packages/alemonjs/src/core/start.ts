import { getConfig } from '../common/config.js';
import { cbpServer } from './cbp/server/main.js';
import { defaultPlatformCommonPrefix, filePrefixCommon } from '../common/variable.js';
import type { StartOptions } from '../types';
import { startPlatformAdapterWithFallback } from './process/platform.js';
import { startModuleAdapter } from './process/module.js';
import { generateSocketPath } from '../common/direct-channel.js';
import { publishCBPFileReady } from './cbp/file-transport.js';

type CBPReadyNotice = {
  type: 'cbp.ready';
  protocolVersion: 'v1';
  transport: 'ws' | 'direct';
  port?: number;
  wsURL?: string;
  socketPath?: string;
};

/** Notify a fork parent that CBP is usable, without requiring it to host WS. */
const notifyParentCBPReady = (notice: CBPReadyNotice) => {
  publishCBPFileReady(notice);

  if (typeof process.send !== 'function') {
    return;
  }

  try {
    process.send(notice);
  } catch {
    // Parent disconnects are not a startup failure.
  }
};

// 得到最恰当的参数
const createOptionsByKey = (options: StartOptions, key: string, defaultValue: any) => {
  const cfg = getConfig();
  const curValue = options?.[key] ?? cfg.argv?.[key];
  const value = curValue ?? cfg.value?.[key] ?? defaultValue;

  return value;
};

/**
 * 启动平台服务
 */
const startPlatform = (options: StartOptions) => {
  const platform = createOptionsByKey(options, 'platform', '');
  const login = createOptionsByKey(options, 'login', '');

  if (!platform && !login) {
    global.__sandbox = true;

    return;
  }
  void startPlatformAdapterWithFallback();
};

/**
 * 启动客户端
 */
const startClient = (options: StartOptions, port?: number) => {
  process.env.input = createOptionsByKey(options, 'input', '');
  process.env.output = createOptionsByKey(options, 'output', '');
  process.env.is_full_receive = String(createOptionsByKey(options, 'is_full_receive', true));
  process.env.port = String(port ?? (createOptionsByKey(options, 'port', '') || ''));
  process.env.url = createOptionsByKey(options, 'url', '');

  startModuleAdapter();
};

let sandboxStarted = false;

/**
 * 启动 alemonjs
 */
export const start = (options: StartOptions | string = {}) => {
  if (typeof options === 'string') {
    options = { input: options };
  }

  const sandbox = process.env.ALEMON_RUNTIME_KIND === 'sandbox';

  if (sandbox) {
    // An imported project entry may call start() again. It must never start
    // another adapter or supervisor inside the test client.
    if (process.env.__ALEMON_IPC === '1' || sandboxStarted) { return; }
    sandboxStarted = true;
    options = { ...options, port: 0, serverPort: 0, autoPort: false, platform: '', login: '', url: '' };
  }
  global.__options = { ...options };

  const port = createOptionsByKey(options, 'port', '');
  const serverPort = createOptionsByKey(options, 'serverPort', '');
  const autoPort = createOptionsByKey(options, 'autoPort', false);
  const platform = createOptionsByKey(options, 'platform', '');
  const login = createOptionsByKey(options, 'login', '');

  if (platform) {
    const reg = filePrefixCommon;

    if (reg.test(platform)) {
      process.env.platform = platform;
      process.env.login = platform.replace(reg, '');
    } else {
      process.env.platform = platform;
      process.env.login = platform;
    }
  } else if (login) {
    process.env.platform = `${defaultPlatformCommonPrefix}${login}`;
    process.env.login = login;
  }

  process.env.port = port ? String(port) : '';
  process.env.serverPort = serverPort ? String(serverPort) : '';
  process.env.autoPort = String(autoPort);
  process.env._port = port ? String(port) : '';
  process.env._serverPort = serverPort ? String(serverPort) : '';
  global.__options._port = port ? Number(port) : undefined;
  global.__options._serverPort = serverPort ? Number(serverPort) : undefined;

  if (port || sandbox) {
    const autoPortEnabled = autoPort === true || autoPort === 'true' || autoPort === 1 || autoPort === '1';

    cbpServer(
      port,
      actualPort => {
        process.env.port = String(actualPort);
        process.env._port = String(actualPort);
        global.__options._port = actualPort;
        const httpURL = `http://127.0.0.1:${actualPort}`;
        const wsURL = `ws://127.0.0.1:${actualPort}`;

        logger.info(`[CBP-Server] ${httpURL}`);
        logger.info(`[CBP-Server] ${wsURL}]`);
        notifyParentCBPReady({ type: 'cbp.ready', protocolVersion: 'v1', transport: 'ws', port: actualPort, wsURL });

        startClient(options, actualPort);
        startPlatform(options);
      },
      autoPortEnabled
    );
  } else {
    const sockPath = generateSocketPath();

    process.env.__ALEMON_DIRECT_SOCK = sockPath;
    logger.info('[Direct-IPC] 平台↔客户端直连');
    notifyParentCBPReady({ type: 'cbp.ready', protocolVersion: 'v1', transport: 'direct', socketPath: sockPath });

    startClient(options);
    startPlatform(options);
  }
};

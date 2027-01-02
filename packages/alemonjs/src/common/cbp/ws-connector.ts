import { WebSocket } from 'ws';
import { logger } from '../logger.js';
import { ResultCode } from '../variable.js';
import { DEVICE_ID_HEADER, reconnectInterval, USER_AGENT_HEADER } from './constants.js';
import { deviceId } from './runtime.js';
import { useHeartbeat } from './heartbeat.js';

export type WSConnectorOptions = {
  url: string;
  role: 'client' | 'platform';
  onOpen?: () => void;
  onMessage: (message: string) => void;
  extraHeaders?: Record<string, string>;
  globalKey: 'chatbotClient' | 'chatbotPlatform';
};

type DisposeConnector = () => void;
const connectors = new Map<WSConnectorOptions['globalKey'], DisposeConnector>();

export const createWSConnector = (options: WSConnectorOptions) => {
  const { url, role, onOpen, onMessage, extraHeaders = {}, globalKey } = options;

  let socket: WebSocket;
  let retry: NodeJS.Timeout | undefined;

  const [heartbeatControl] = useHeartbeat({
    ping: () => {
      socket.ping();
    },
    isConnected: () => {
      return global[globalKey] === socket && socket.readyState === WebSocket.OPEN;
    },
    terminate: () => {
      try {
        socket.terminate();
      } catch (error) {
        logger.debug({
          code: ResultCode.Fail,
          message: '强制断开连接失败',
          data: error
        });
      }
    }
  });

  const start = () => {
    const ws = new WebSocket(url, {
      headers: {
        [USER_AGENT_HEADER]: role,
        [DEVICE_ID_HEADER]: deviceId,
        ...extraHeaders
      }
    });

    // A malformed replacement URL must not tear down the working connector.
    if (!socket) {
      connectors.get(globalKey)?.();
      connectors.set(globalKey, dispose);
    }
    socket = ws;
    global[globalKey] = ws;
    ws.on('open', () => {
      if (global[globalKey] !== ws) { return; }
      heartbeatControl.start();
      onOpen?.();
    });

    ws.on('pong', () => {
      if (global[globalKey] !== ws) { return; }
      heartbeatControl.pong();
    });

    ws.on('message', (message: Buffer | string) => {
      if (global[globalKey] !== ws) { return; }
      onMessage(message.toString());
    });

    ws.on('close', (code?: number) => {
      if (global[globalKey] !== ws) { return; }
      heartbeatControl.stop();
      logger.warn({
        code: ResultCode.Fail,
        message: `${role} 连接关闭，尝试重新连接...`,
        data: code
      });
      Reflect.deleteProperty(global, globalKey);
      retry = setTimeout(() => {
        if (!global[globalKey]) { start(); }
      }, reconnectInterval);
    });

    ws.on('error', (err: Error) => {
      if (global[globalKey] !== ws) { return; }
      logger.error({
        code: ResultCode.Fail,
        message: `${role} 端错误`,
        data: err
      });
    });
  };

  const dispose = () => {
    clearTimeout(retry);
    heartbeatControl.stop();
    if (global[globalKey] === socket) { Reflect.deleteProperty(global, globalKey); }
    socket?.terminate();
  };

  start();

  return { heartbeatControl };
};

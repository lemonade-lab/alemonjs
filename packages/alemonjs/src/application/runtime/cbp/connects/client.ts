import * as flattedJSON from 'flatted';
import { onProcessor } from '../../event-processor.js';
import { FULL_RECEIVE_HEADER, ResultCode, createWSConnector } from '../../../../common/index.js';
import { completeRequest, disconnectRequests } from '../processor/request-registry.js';
import type { CBPClientOptions } from '../../../../common/cbp/typings.js';
import { setDirectSend } from '../processor/transport.js';
import { createDirectServer } from '../../../../common/direct-channel.js';
import { normalizeInboundMessage } from '../../../../common/cbp/normalize.js';

const notifyTransportReady = (transport: 'ipc' | 'direct' | 'ws') => {
  if (typeof process.send !== 'function' || process.connected === false) { return; }
  const report = (error?: Error | null) => {
    if (error) { logger.warn({ code: ResultCode.Fail, message: 'CBP 就绪通知发送失败', data: error }); }
  };

  try {
    process.send({ type: 'transport_ready', protocolVersion: 'v2', transport }, report);
  } catch (error) {
    report(error as Error);
  }
};

/**
 * 通用入站消息处理（直连 / IPC / WS 共用）
 */
const handleInboundMessage = (message: unknown, owner: object) => {
  const normalized = normalizeInboundMessage(message);

  if (!normalized) {
    return;
  }

  if (normalized.kind === 'api.res') {
    completeRequest('api', normalized.replyTo, owner, normalized.results);
  } else if (normalized.kind === 'action.res') {
    completeRequest('action', normalized.replyTo, owner, normalized.results);
  } else if (normalized.kind === 'event') {
    // 事件消息
    onProcessor(normalized.eventName as any, normalized.event as any, normalized.raw);
  } else if (normalized.kind === 'control' && normalized.op === 'sync') {
    const env = normalized.payload?.env;

    if (env && typeof env === 'object') {
      for (const key in env) {
        process.env[key] = String(env[key]);
      }
    }
  }
};

/**
 * 直连模式的客户端（Unix Domain Socket 服务端，平台直连过来）
 * 完全绕过主进程，延迟 ≈ 20μs
 */
const cbpClientDirect = (sockPath: string, open: () => void) => {
  let send: (data: any) => boolean;

  createDirectServer(sockPath, data => handleInboundMessage(data, send), () => disconnectRequests(send))
    .then(channel => {
      // 设置直连发送函数（供 sendAction / sendAPI 使用）
      send = channel.send;
      setDirectSend(send);
      notifyTransportReady('direct');
      open();

      logger.debug({
        code: ResultCode.Ok,
        message: '客户端已启用直连通道模式（Unix Domain Socket）',
        data: null
      });
    })
    .catch(err => {
      logger.error({
        code: ResultCode.Fail,
        message: '客户端直连通道建立失败，回退 fork IPC',
        data: err
      });
      // 降级到 fork IPC
      cbpClientIPC(open);
    });
};

/**
 * IPC 模式的客户端（fork IPC 通道，经主进程桥接）
 */
let ipcListener: ((message: unknown) => void) | undefined;
const cbpClientIPC = (open: () => void) => {
  // 监听来自主进程的 IPC 消息
  if (ipcListener) { process.off('message', ipcListener); }
  ipcListener = (message: any) => {
    try {
      const msg = typeof message === 'string' ? JSON.parse(message) : message;

      if (msg?.type === 'ipc:data') {
        handleInboundMessage(msg.data, process);
      }
    } catch (error) {
      logger.error({
        code: ResultCode.Fail,
        message: 'IPC 客户端解析消息失败',
        data: error
      });
    }
  };
  process.on('message', ipcListener);

  // 就绪回调
  notifyTransportReady('ipc');
  open();

  logger.debug({
    code: ResultCode.Ok,
    message: '客户端已启用 IPC 极速通讯模式',
    data: null
  });
};

/**
 * CBP 客户端（自动检测 直连 / IPC / WebSocket 模式）
 * 优先级：直连通道 > fork IPC > WebSocket
 * @param url
 * @param options
 */
export const cbpClient = (url: string, options: CBPClientOptions = {}) => {
  const { open = () => {}, isFullReceive = true } = options;

  // 优先：直连通道（纯 IPC 模式，完全绕过主进程）
  if (process.env.__ALEMON_DIRECT_SOCK && typeof process.send === 'function') {
    cbpClientDirect(process.env.__ALEMON_DIRECT_SOCK, open);

    return;
  }

  // 次选：fork IPC（混合模式，经主进程桥接）
  if (process.env.__ALEMON_IPC === '1' && typeof process.send === 'function') {
    cbpClientIPC(open);

    return;
  }

  // 以下为 WebSocket 模式（原有逻辑）
  createWSConnector({
    url,
    role: 'client',
    globalKey: 'chatbotClient',
    extraHeaders: {
      [FULL_RECEIVE_HEADER]: isFullReceive ? '1' : '0'
    },
    onOpen: () => {
      notifyTransportReady('ws');
      open();
    },
    onMessage: (messageStr: string) => {
      try {
        const parsedMessage = flattedJSON.parse(messageStr);

        handleInboundMessage(parsedMessage, global.chatbotClient);
      } catch (error) {
        logger.error({
          code: ResultCode.Fail,
          message: '客户端解析消息失败',
          data: error
        });
      }
    }
  });
};

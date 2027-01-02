import Koa from 'koa';
import { WebSocketServer, WebSocket } from 'ws';
import * as flattedJSON from 'flatted';
import koaCors from '@koa/cors';
import MessageRouter from '../routers/router';
import { DEVICE_ID_HEADER, FULL_RECEIVE_HEADER, ResultCode, USER_AGENT_HEADER, USER_AGENT_HEADER_VALUE_MAP } from '../../../common/index.js';
import { childrenBind, childrenClient, clientBindCount, bindChannelToClient, unbindClient, fullClient, platformClient } from '../processor/config';
import { createTestOneController } from './testone';
import { forwardFromClient, getClientChild, notifyParentCBPEvent } from '../../process/ipc-bridge.js';
import { publishCBPFileEvent } from '../file-transport.js';
import {
  getNormalizedDeviceId,
  getNormalizedEventRouteId,
  isNormalizedActionRequest,
  isNormalizedApiRequest,
  normalizeInboundMessage,
  toLegacyActionData,
  toLegacyApiData
} from '../../../common/cbp/normalize.js';

const stringifyForSocket = (payload: unknown) => {
  return flattedJSON.stringify(payload);
};

/**
 * Forward a request from an external CBP client (for example a Go control process).
 * In WebSocket-platform mode this targets the platform socket; in fork mode it crosses
 * the main-process IPC bridge to the platform child.
 */
const forwardExternalRequestToPlatform = (message: string) => {
  if (platformClient.size > 0) {
    platformClient.forEach((platformWs, platformId) => {
      if (platformWs.readyState === WebSocket.OPEN) {
        platformWs.send(message);
      } else {
        platformClient.delete(platformId);
      }
    });

    return;
  }

  try {
    forwardFromClient(flattedJSON.parse(message));
  } catch {
    // Invalid client payloads are ignored; the request side will time out as before.
  }
};

const normalizeTestOneOutboundMessage = (message: string) => {
  try {
    const inbound = flattedJSON.parse(String(message));
    const normalized = normalizeInboundMessage(inbound);

    if (isNormalizedActionRequest(normalized)) {
      return stringifyForSocket(toLegacyActionData(normalized));
    }

    if (isNormalizedApiRequest(normalized)) {
      return stringifyForSocket(toLegacyApiData(normalized));
    }
  } catch {
    // 保持原始消息兜底转发
  }

  return message.toString();
};

const routeNormalizedMessage = (message: string, input: unknown) => {
  const normalized = normalizeInboundMessage(input);

  if (!normalized) {
    return { normalized: null, handled: false } as const;
  }

  if (normalized.kind === 'api.res' || normalized.kind === 'action.res') {
    const resolvedDeviceId = getNormalizedDeviceId(normalized);

    if (resolvedDeviceId) {
      routeMessageToDevice(resolvedDeviceId, message);
    }

    return { normalized, handled: true } as const;
  }

  if (normalized.kind === 'event') {
    const routeId = getNormalizedEventRouteId(normalized);

    handleEvent(message, routeId || '');

    return { normalized, handled: true } as const;
  }

  return { normalized, handled: false } as const;
};

// 路由消息到指定设备（统一处理 api 和 action 的客户端查找逻辑）
const routeMessageToDevice = (DeviceId: string, message: string) => {
  if (childrenClient.has(DeviceId)) {
    const clientWs = childrenClient.get(DeviceId);

    if (clientWs?.readyState === WebSocket.OPEN) {
      clientWs.send(message);
    } else {
      childrenClient.delete(DeviceId);
    }
  } else if (fullClient.has(DeviceId)) {
    const clientWs = fullClient.get(DeviceId);

    if (clientWs?.readyState === WebSocket.OPEN) {
      clientWs.send(message);
    } else {
      fullClient.delete(DeviceId);
    }
  } else {
    // WebSocket Map 中找不到该设备，尝试 IPC 桥转发（fork 模式）
    const clientChild = getClientChild();

    if (clientChild?.connected) {
      try {
        const parsed = flattedJSON.parse(String(message));

        clientChild.send({ type: 'ipc:data', data: parsed });
      } catch {
        // 解析失败忽略
      }
    }
  }
};

// 处理事件
const handleEvent = (message: string, ID: string) => {
  // WebSocket 平台模式没有经过 fork IPC；仍需让管理 AlemonJS 的父进程观察到事件。
  try {
    const event = flattedJSON.parse(String(message));

    notifyParentCBPEvent(event);
    publishCBPFileEvent(event);
  } catch {
    // Keep the existing websocket routing fallback for malformed payloads.
  }

  // 尝试通过 IPC 桥转发到客户端子进程（fork 模式下 WebSocket Map 为空）
  const clientChild = getClientChild();

  if (clientChild?.connected) {
    try {
      const parsed = flattedJSON.parse(String(message));

      clientChild.send({ type: 'ipc:data', data: parsed });
    } catch {
      // 解析失败忽略
    }
  }

  // 全量客户端（WebSocket 直连的前端 UI 等）
  fullClient.forEach((clientWs, clientId) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(message);
    } else {
      fullClient.delete(clientId);
    }
  });
  // 根据所在群进行分流。
  // 确保同一个频道的消息。都流向同一个客户端。
  if (!ID) {
    logger.error({
      code: ResultCode.Fail,
      message: '消息缺少标识符 ID',
      data: null
    });

    return;
  }
  // 重新绑定并发送消息（使用 O(1) 计数器查找最少绑定的客户端）
  const reBind = () => {
    if (childrenClient.size === 0) {
      return;
    } else if (childrenClient.size === 1) {
      // 只有一个客户端，直接绑定
      const [bindId, clientWs] = childrenClient.entries().next().value;

      bindChannelToClient(ID, bindId);
      clientWs.send(message);

      return;
    }
    // O(1) 计数器查找绑定最少的客户端（替代 O(n) 全量扫描）
    let minCount = Infinity;
    let bindId: string | null = null;

    childrenClient.forEach((_, id) => {
      const count = clientBindCount.get(id) ?? 0;

      if (count < minCount) {
        minCount = count;
        bindId = id;
      }
    });
    if (bindId) {
      const clientWs = childrenClient.get(bindId);

      if (clientWs?.readyState === WebSocket.OPEN) {
        // 进行绑定
        bindChannelToClient(ID, bindId);
        // 发送消息到绑定的客户端
        clientWs.send(message);
      } else {
        // 如果连接已关闭，删除该客户端
        childrenClient.delete(bindId);
        unbindClient(bindId);
        // 重新进行绑定
        reBind();
      }
    } else {
      logger.error({
        code: ResultCode.Fail,
        message: '服务端出现意外，无法绑定客户端',
        data: null
      });
    }
  };

  // 判断该id是否被分配过
  if (!childrenBind.has(ID)) {
    // 进行绑定
    reBind();

    return;
  }
  const bindId = childrenBind.get(ID);

  if (!childrenClient.has(bindId)) {
    // 出现意外。
    // 重新进行绑定。
    reBind();

    return;
  }
  const clientWs = childrenClient.get(bindId);

  if (clientWs?.readyState !== WebSocket.OPEN) {
    // 如果连接已关闭，删除该客户端
    childrenClient.delete(bindId);
    // 重新进行绑定
    reBind();

    return;
  }
  clientWs.send(message);
};

// 设置子客户端
const setChildrenClient = (originId: string, ws: WebSocket) => {
  childrenClient.set(originId, ws);
  // 得到子客户端的消息。只会是actions请求。
  ws.on('message', (message: string) => {
    if (global.__sandbox) {
      if (global.testoneClient?.readyState === WebSocket.OPEN) {
        global.testoneClient.send(normalizeTestOneOutboundMessage(message.toString()));
      }

      return;
    }

    forwardExternalRequestToPlatform(message.toString());
  });
  // 处理关闭事件
  ws.on('close', () => {
    childrenClient.delete(originId);
    // 清理该客户端的所有频道绑定记录（防止内存泄漏）
    unbindClient(originId);
    logger.debug({
      code: ResultCode.Fail,
      message: `Client ${originId} disconnected`,
      data: null
    });
  });
  ws.on('error', err => {
    logger.error({
      code: ResultCode.Fail,
      message: `Client ${originId} error`,
      data: err
    });
  });
};

// 全量客户端
const setFullClient = (originId: string, ws: WebSocket) => {
  fullClient.set(originId, ws);
  // 处理消息事件
  ws.on('message', (message: string) => {
    if (global.__sandbox) {
      if (global.testoneClient?.readyState === WebSocket.OPEN) {
        global.testoneClient.send(normalizeTestOneOutboundMessage(message.toString()));
      }

      return;
    }

    forwardExternalRequestToPlatform(message.toString());
  });
  // 处理关闭事件
  ws.on('close', () => {
    fullClient.delete(originId);
    logger.debug({
      code: ResultCode.Fail,
      message: `Client ${originId} disconnected`,
      data: null
    });
  });
};

/**
 * @param originId
 * @param ws
 */
const setPlatformClient = (originId: string, ws: WebSocket) => {
  // 仅允许有一个平台连接
  if (platformClient.size > 0) {
    logger.error({
      code: ResultCode.Fail,
      message: `平台连接已存在: ${originId}`,
      data: null
    });
    ws.close(); // 关闭新连接

    return;
  }
  // 设置平台客户端
  platformClient.set(originId, ws);

  // 得到平台客户端的消息
  ws.on('message', (message: string) => {
    try {
      const inbound = flattedJSON.parse(message.toString());

      routeNormalizedMessage(message.toString(), inbound);

      logger.debug({
        code: ResultCode.Ok,
        message: '服务端接收到消息',
        data: inbound
      });
    } catch (error) {
      logger.error({
        code: ResultCode.Fail,
        message: '服务端解析平台消息失败',
        data: error
      });
    }
  });

  // 处理关闭事件
  ws.on('close', () => {
    platformClient.delete(originId);
    logger.debug({
      code: ResultCode.Fail,
      message: `Client ${originId} disconnected`,
      data: null
    });
  });

  ws.on('error', err => {
    logger.error({
      code: ResultCode.Fail,
      message: `Client ${originId} error`,
      data: err
    });
  });
};

/**
 * @param originId
 * @param ws
 */
const setTestOnePlatformClient = (ws: WebSocket) => {
  if (global.testoneClient) {
    delete global.testoneClient;
  }

  global.testoneClient = ws;

  const controller = createTestOneController(ws, null);

  // 得到平台客户端的消息
  ws.on('message', (message: string) => {
    try {
      const inbound = flattedJSON.parse(message.toString());
      const { handled } = routeNormalizedMessage(message.toString(), inbound);

      logger.debug({
        code: ResultCode.Ok,
        message: '测试端接收到消息',
        data: inbound
      });

      if (!handled) {
        controller.onMessage(inbound);
      }
    } catch (error) {
      logger.error({
        code: ResultCode.Fail,
        message: '测试端解析平台消息失败',
        data: error
      });
    }
  });

  // 处理关闭事件
  ws.on('close', () => {
    controller.close();
  });

  ws.on('error', err => {
    controller.error(err);
  });
};

/**
 * CBP 服务器
 * @param port
 * @param listeningListener
 */
export const cbpServer = (port: number, listeningListener?: (port: number) => void, autoPort = false) => {
  if (global.chatbotServer) {
    delete global.chatbotServer;
  }

  // 重连计数
  let count = 0;
  let currentPort = port;

  /**
   * 获取重连时间
   * @returns
   */
  const getReConnectTime = () => {
    count++; // 增加重连计数
    const time = count > 3 ? 1000 * 6 : 1000 * 1;
    let curTime = count > 6 ? 1000 * count * 2 : time;

    // 最大不超过 10 分钟。
    if (curTime >= 1000 * 60 * 10) {
      curTime = 1000 * 60 * 10;
    }
    const mTime = (curTime / 1000 / 60).toFixed(2);

    logger.info(`[alemonjs][CBP Server] 第 ${count} 次重连，等待 ${mTime} 分钟后重新连接`);

    return curTime;
  };

  /**
   * 创建服务器
   * @returns
   */
  const createServer = () => {
    try {
      // create
      const app = new Koa();

      // MessageRouter
      app.use(MessageRouter.routes());
      app.use(MessageRouter.allowedMethods());
      // Cors
      app.use(
        koaCors({
          origin: '*', // 允许所有来源
          allowMethods: ['GET', 'POST', 'PUT', 'DELETE'] // 允许的 HTTP 方法
        })
      );
      const sandbox = process.env.ALEMON_RUNTIME_KIND === 'sandbox';
      const ready = () => {
        const address = server.address();

        if (address && typeof address !== 'string') { listeningListener?.(address.port); }
      };
      const server = sandbox ? app.listen(0, '127.0.0.1', ready) : app.listen(currentPort, ready);

      // 创建 WebSocketServer 并监听同一个端口
      global.chatbotServer = new WebSocketServer({ server });

      // 处理客户端连接
      global.chatbotServer.on('connection', (ws, request) => {
        // 测试平台的连接
        if (request.url === '/testone') {
          if (!global.__sandbox || (sandbox && request.headers['x-alx-sandbox'] !== process.env.ALEMON_SANDBOX_ID)) {
            ws.close(4000, 'Sandbox mode required');

            return;
          }
          setTestOnePlatformClient(ws);

          return;
        }

        // 读取请求头中的 来源
        const headers = request.headers;
        const origin = headers[USER_AGENT_HEADER] || USER_AGENT_HEADER_VALUE_MAP.client;
        // 来源id
        const originId = headers[DEVICE_ID_HEADER] as string;

        if (!originId) {
          // 如果没有来源 ID，拒绝连接
          ws.close(4000, 'Missing Device ID');

          return;
        }
        logger.debug({
          code: ResultCode.Ok,
          message: `Client ${originId} connected`,
          data: null
        });
        // 根据来源进行分类
        if (origin === USER_AGENT_HEADER_VALUE_MAP.platform) {
          setPlatformClient(originId, ws);

          return;
        } else if (origin === USER_AGENT_HEADER_VALUE_MAP.client) {
          // 连接时，需要给客户端发送主动消息
          ws.send(
            flattedJSON.stringify({
              active: 'sync',
              payload: {
                env: {
                  // 同步login 和 platform 环境变量
                  login: process.env.login,
                  platform: process.env.platform
                }
              },
              // 主动消息
              activeId: originId
            })
          );
        }
        const isFullReceive = headers[FULL_RECEIVE_HEADER] === '1';

        // 如果是全量接收
        if (isFullReceive) {
          setFullClient(originId, ws);

          return;
        }
        setChildrenClient(originId, ws);
      });

      chatbotServer.on('error', (err: { code: string; message: string; stack?: string }) => {
        // 清理所有客户端连接
        platformClient.clear();
        childrenClient.clear();
        fullClient.clear();
        childrenBind.clear();
        clientBindCount.clear();
        delete global.testoneClient;

        // 发现是端口已经被占用
        if (err.code === 'EADDRINUSE') {
          logger.error({
            code: ResultCode.FailInternal,
            message: autoPort ? `端口 ${currentPort} 已被占用，尝试使用端口 ${currentPort + 1}` : `端口 ${currentPort} 已被占用，请检查是否有其他服务在运行`,
            data: err.message
          });

          const reCreateTime = autoPort ? 0 : getReConnectTime();

          if (autoPort) {
            currentPort++;
          }

          // 清理所有客户端连接，开始重新创建服务器
          setTimeout(() => {
            createServer();
          }, reCreateTime);
        } else {
          logger.error({
            code: ResultCode.FailInternal,
            message: 'WebSocket server error',
            data: err.message || 'Unknown error'
          });
        }
      });

      chatbotServer.on('close', () => {
        logger.warn({
          code: ResultCode.Ok,
          message: 'WebSocket server closed',
          data: null
        });
        // 清理所有客户端连接
        platformClient.clear();
        childrenClient.clear();
        fullClient.clear();
        childrenBind.clear();
        clientBindCount.clear();
      });
    } catch (error) {
      logger.error({
        code: ResultCode.FailInternal,
        message: '创建 CBP 服务器失败',
        data: error
      });
    }
  };

  createServer();
};

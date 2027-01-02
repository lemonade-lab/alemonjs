import { ExponentialBackoff, noJitterGenerator, type IBackoff } from 'cockatiel';
import https from 'https';
import WebSocket from 'ws';
import http from 'http';
import { logger } from 'alemonjs';
import { MilkyAPI } from './api';
import type { MilkyEventMap } from './typing';
import type { MilkyEvent } from './types';

export type MilkyClientOptions = {
  host: string;
  port: number;
  prefix?: string;
  connection?: 'ws' | 'sse' | 'webhook';
  access_token?: string;
  http_timeout?: number;
  heartbeat?: number;
  reconnect_interval?: number;
  webhook_path?: string;
  webhook_port?: number;
};

const defaultReconnect = 10_000;
const defaultHeartbeat = 30_000;

/**
 * Milky 事件传输客户端。
 *
 * 协议端在 /event 提供 SSE 与 WebSocket 事件推送，也支持 WebHook。
 * API 调用统一走 MilkyAPI 的 POST /api/:action。
 */
export class MilkyClient extends MilkyAPI {
  #options: MilkyClientOptions;
  #events: { [K in keyof MilkyEventMap]?: (event: any) => any } = {};
  #ws: WebSocket | null = null;
  #server: http.Server | null = null;
  #sseRequest: http.ClientRequest | null = null;
  #heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #reconnectAttempts = 0;
  #backoff?: IBackoff<unknown>;
  #handshake?: NodeJS.Timeout;
  #closedByUser = false;

  constructor(options: MilkyClientOptions) {
    const baseUrl = MilkyClient.buildBaseUrl(options);
    const apiBaseUrl = `${baseUrl}/api`;

    super({
      baseUrl,
      apiBaseUrl,
      accessToken: options.access_token ?? '',
      timeoutMs: (options.http_timeout ?? 15) * 1000
    });

    this.#options = {
      ...options,
      prefix: options.prefix ?? '',
      connection: options.connection ?? 'ws',
      heartbeat: (options.heartbeat ?? 30) * 1000,
      reconnect_interval: (options.reconnect_interval ?? 10) * 1000,
      webhook_path: options.webhook_path ?? '/milky',
      webhook_port: options.webhook_port ?? 17159
    };

    this.updateConnectionStatus({
      state: 'idle',
      transport: this.#options.connection
    });
  }

  static buildBaseUrl(options: MilkyClientOptions) {
    const prefix = options.prefix ? `/${String(options.prefix).replace(/^\/+|\/+$/g, '')}` : '';
    const host = options.host;

    if (/^https?:\/\//.test(host)) {
      const url = new URL(host);

      if (!url.port && options.port) {
        url.port = String(options.port);
      }
      const path = url.pathname.replace(/\/+$/, '');

      return `${url.protocol}//${url.host}${path}${prefix}`;
    }

    return `http://${host}:${options.port}${prefix}`;
  }

  get connectionMode() {
    return this.#options.connection;
  }

  #buildEventUrl(kind: 'ws' | 'http') {
    const url = new URL(`${this.apiBaseUrl.replace(/\/api$/, '')}/event`);

    if (kind === 'ws') {
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    }

    return url;
  }

  #emit(name: string, event: any) {
    Promise.resolve(this.#events[name as keyof MilkyEventMap]?.(event)).catch(error => logger.error('[Milky] 事件处理失败', error));
  }

  on<T extends keyof MilkyEventMap>(key: T, val: (event: MilkyEventMap[T]) => any) {
    this.#events[key] = val;

    return this;
  }

  #isAuthorized(request: http.IncomingMessage) {
    const token = this.#options.access_token;

    if (!token) {
      return true;
    }
    const authorization = request.headers.authorization;

    return authorization === `Bearer ${token}` || authorization === token;
  }

  #clearHeartbeat() {
    if (this.#heartbeatTimer) {
      clearInterval(this.#heartbeatTimer);
    }
    this.#heartbeatTimer = null;
  }

  #startHeartbeat(ws: WebSocket) {
    this.#clearHeartbeat();
    let waiting = false;

    ws.on('pong', () => { waiting = false; });
    // Active event streams also prove liveness, even on gateways without pong.
    ws.on('message', () => {
      if (ws !== this.#ws) { return; }
      waiting = false;
      this.#heartbeatTimer?.refresh();
    });
    this.#heartbeatTimer = setInterval(() => {
      if (ws !== this.#ws || ws.readyState !== WebSocket.OPEN) { return; }
      if (waiting) { return this.#scheduleReconnect('WebSocket 心跳超时'); }
      waiting = true;
      try {
        ws.ping(error => {
          if (error && ws === this.#ws) { this.#scheduleReconnect('WebSocket 心跳失败'); }
        });
      } catch {
        this.#scheduleReconnect('WebSocket 心跳失败');
      }
    }, this.#options.heartbeat ?? defaultHeartbeat);
  }

  #release() {
    clearTimeout(this.#handshake);
    this.#clearHeartbeat();
    const ws = this.#ws;
    const req = this.#sseRequest;

    this.#ws = null;
    this.#sseRequest = null;
    req?.destroy();
    ws?.terminate();
  }

  #getReconnectDelay() {
    const base = this.#options.reconnect_interval ?? defaultReconnect;

    // Preserve the original 2x first delay, 32x multiplier cap and 30s ceiling.
    this.#backoff = this.#backoff?.next(undefined) ?? new ExponentialBackoff({
      initialDelay: base * 2,
      maxDelay: Math.min(base * 32, 30_000),
      generator: noJitterGenerator
    }).next();

    return this.#backoff.duration;
  }

  #scheduleReconnect(reason: string) {
    if (this.#options.connection === 'webhook' || this.#closedByUser) {
      return;
    }
    if (this.#reconnectTimer) {
      return;
    }

    this.#release();
    if (this.getConnectionStatus().state !== 'failed') { this.updateConnectionStatus({ state: 'offline', reason }); }
    this.#reconnectAttempts++;
    const delay = this.#getReconnectDelay();

    logger.info(`[Milky] ${reason}，${delay}ms 后重新连接（第 ${this.#reconnectAttempts} 次）`);
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      if (!this.#closedByUser) { this.connect(); }
    }, delay);
  }

  async #onConnect(current: () => boolean) {
    try {
      const loginInfo = await this.getLoginInfo();

      if (!current()) { return; }
      if (loginInfo.retcode !== 0 || !loginInfo.data) {
        throw new Error(`获取登录信息失败: ${loginInfo.error || loginInfo.wording || 'unknown error'}`);
      }
      const selfId = String(loginInfo.data.uin ?? loginInfo.data.user_id ?? '');

      this.#reconnectAttempts = 0;
      this.#backoff = undefined;
      this.updateConnectionStatus({ state: 'ready', selfId, reason: undefined });
      logger.mark(`[Milky] ${loginInfo.data.nickname ?? 'Bot'}(${selfId}) 已连接`);
      try {
        this.#emit('READY', { self_id: selfId, info: loginInfo.data } as MilkyEventMap['READY']);
      } catch (error) {
        logger.error('[Milky] READY 事件处理失败', error);
      }
    } catch (error: any) {
      if (!current()) { return; }
      this.updateConnectionStatus({ state: 'failed', reason: error?.message ?? String(error) });
      logger.error(`[Milky] 初始化失败: ${error?.message ?? error}`);
      this.#scheduleReconnect('初始化失败');
    }
  }

  #handleEvent(event: MilkyEvent) {
    if (!event?.event_type) {
      logger.debug(`[Milky] 收到未知数据: ${JSON.stringify(event)}`);

      return;
    }

    logger.debug(`[Milky] 收到事件: ${event.event_type}`);
    this.#emit('EVENT', event);
  }

  #connectWs() {
    const url = this.#buildEventUrl('ws');

    if (this.#options.access_token) {
      url.searchParams.set('access_token', this.#options.access_token);
    }

    const headers = this.#options.access_token ? { Authorization: `Bearer ${this.#options.access_token}` } : undefined;
    const ws = new WebSocket(url, { headers, handshakeTimeout: (this.#options.http_timeout ?? 15) * 1000 });

    this.#ws = ws;
    this.updateConnectionStatus({ state: 'connecting', transport: 'ws' });

    ws.on('open', () => {
      if (ws !== this.#ws) { return; }
      logger.info('[Milky] WebSocket 已连接');
      this.#startHeartbeat(ws);
      void this.#onConnect(() => ws === this.#ws);
    });

    ws.on('message', data => {
      if (ws !== this.#ws) { return; }
      try {
        const event = JSON.parse(data.toString());

        this.#handleEvent(event);
      } catch (error: any) {
        logger.error(`[Milky] WebSocket 消息解析失败: ${error?.message ?? error}`);
      }
    });

    ws.on('close', (code, reason) => {
      if (this.#ws !== ws) {
        return;
      }
      this.#clearHeartbeat();
      this.#ws = null;
      this.updateConnectionStatus({ state: 'offline', reason: `WebSocket 已断开 (${code})` });
      logger.warn(`[Milky] WebSocket 已断开: ${code} - ${reason.toString('utf8')}`);
      this.#scheduleReconnect('WebSocket 已断开');
    });

    ws.on('error', (error: Error) => {
      if (this.#ws !== ws) {
        return;
      }
      logger.error(`[Milky] WebSocket 错误: ${error.message}`);
      this.updateConnectionStatus({ state: 'offline', reason: error.message });
      this.#scheduleReconnect('WebSocket 发生错误');
    });
  }

  #connectSse() {
    const url = this.#buildEventUrl('http');

    if (this.#options.access_token) {
      url.searchParams.set('access_token', this.#options.access_token);
    }

    const headers: Record<string, string> = {
      Accept: 'text/event-stream'
    };

    if (this.#options.access_token) {
      headers.Authorization = `Bearer ${this.#options.access_token}`;
    }

    const transport = url.protocol === 'https:' ? https : http;
    const req = transport.get(url, { headers }, res => {
      if (this.#sseRequest !== req) { return res.destroy(); }
      clearTimeout(this.#handshake);
      if (res.statusCode !== 200) {
        this.updateConnectionStatus({ state: 'failed', reason: `SSE HTTP ${res.statusCode}` });
        res.resume();
        this.#scheduleReconnect('SSE 连接失败');

        return;
      }

      this.updateConnectionStatus({ state: 'connecting', transport: 'sse' });
      logger.info('[Milky] SSE 已连接');
      void this.#onConnect(() => req === this.#sseRequest);

      let buffer = '';

      res.setEncoding('utf8');

      res.on('data', (chunk: string) => {
        if (req !== this.#sseRequest) { return; }
        buffer += chunk;

        // SSE 事件以空行分隔，这里只处理 data: 行。
        const events = buffer.split(/\r?\n\r?\n/);

        buffer = events.pop() ?? '';

        for (const block of events) {
          if (req !== this.#sseRequest) { return; }
          const dataLines = block
            .split(/\r?\n/)
            .filter(line => line.startsWith('data:'))
            .map(line => line.slice(5).trimStart());

          if (dataLines.length <= 0) {
            continue;
          }

          try {
            const event = JSON.parse(dataLines.join('\n'));

            this.#handleEvent(event);
          } catch (error: any) {
            logger.error(`[Milky] SSE 消息解析失败: ${error?.message ?? error}`);
          }
        }
      });

      res.on('close', () => {
        if (this.#sseRequest !== req) {
          return;
        }
        this.#sseRequest = null;
        this.updateConnectionStatus({ state: 'offline', reason: 'SSE 已断开' });
        logger.warn('[Milky] SSE 已断开');
        this.#scheduleReconnect('SSE 已断开');
      });

      res.on('error', (error: Error) => {
        if (req !== this.#sseRequest) { return; }
        logger.error(`[Milky] SSE 错误: ${error.message}`);
        this.updateConnectionStatus({ state: 'offline', reason: error.message });
        this.#scheduleReconnect('SSE 发生错误');
      });
    });

    this.#sseRequest = req;
    this.updateConnectionStatus({ state: 'connecting', transport: 'sse' });
    this.#handshake = setTimeout(() => {
      if (req === this.#sseRequest) { this.#scheduleReconnect('SSE 握手超时'); }
    }, (this.#options.http_timeout ?? 15) * 1000);

    req.on('error', (error: Error) => {
      if (req !== this.#sseRequest) { return; }
      logger.error(`[Milky] SSE 请求错误: ${error.message}`);
      this.updateConnectionStatus({ state: 'offline', reason: error.message });
      this.#scheduleReconnect('SSE 请求错误');
    });
  }

  #startWebhook() {
    if (this.#server) {
      return;
    }

    const server = http.createServer((req, res) => {
      const path = (req.url ?? '/').split('?')[0];

      if (req.method !== 'POST' || path !== this.#options.webhook_path) {
        res.statusCode = 404;
        res.end('not found');

        return;
      }

      if (!this.#isAuthorized(req)) {
        logger.warn('[Milky] 已拒绝未认证的 WebHook 请求');
        res.statusCode = 401;
        res.end('unauthorized');

        return;
      }

      let body = '';

      req.on('data', chunk => {
        body += chunk;
      });

      req.on('error', () => res.destroy());
      req.on('end', () => {
        if (server !== this.#server) { return res.writeHead(503).end(); }
        try {
          const event = JSON.parse(body || '{}');

          this.#handleEvent(event);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ status: 'ok', retcode: 0, data: {} }));
        } catch (error: any) {
          logger.error(`[Milky] WebHook 处理失败: ${error?.message ?? error}`);
          res.statusCode = 400;
          res.end('bad request');
        }
      });
    });

    this.#server = server;
    server.on('error', error => {
      if (server !== this.#server) { return; }
      this.updateConnectionStatus({ state: 'failed', reason: error.message });
      if (!server.listening) { this.#server = null; }
      logger.error(`[Milky] WebHook server error: ${error.message}`);
    });

    server.listen(this.#options.webhook_port ?? 17159, () => {
      if (server !== this.#server) { return; }
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : this.#options.webhook_port;

      logger.info(`[Milky] WebHook 已监听: http://127.0.0.1:${port}${this.#options.webhook_path}`);
      this.updateConnectionStatus({ state: 'connecting', transport: 'webhook' });
      void this.#onConnect(() => this.#server === server);
    });
  }

  connect() {
    if (this.#ws || this.#sseRequest || this.#server || this.#reconnectTimer) { return; }
    this.#closedByUser = false;

    switch (this.#options.connection) {
      case 'ws':
        this.#connectWs();
        break;
      case 'sse':
        this.#connectSse();
        break;
      case 'webhook':
        this.#startWebhook();
        break;
      default:
        this.updateConnectionStatus({
          state: 'failed',
          reason: `不支持的连接方式: ${String(this.#options.connection)}`
        });
        break;
    }
  }

  close() {
    this.#closedByUser = true;
    clearTimeout(this.#handshake);
    this.#backoff = undefined;
    this.#reconnectAttempts = 0;
    this.#clearHeartbeat();
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    if (this.#sseRequest) {
      this.#sseRequest.destroy();
      this.#sseRequest = null;
    }
    if (this.#ws) {
      this.#ws.close(1000, 'adapter closing');
      this.#ws = null;
    }
    if (this.#server) {
      this.#server.close();
      this.#server = null;
    }
    this.updateConnectionStatus({ state: 'offline', reason: 'adapter closing' });
  }
}

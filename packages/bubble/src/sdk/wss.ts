import WebSocket from 'ws';
import { logger } from 'alemonjs';
import { BubbleAPI } from './api.js';
import { getBubbleConfig } from '../config.js';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { type IntentsEnum, type BubbleEventMap, AIntentsEventsEnum } from './types.js';
import { ExponentialBackoff, halfJitterGenerator, type IBackoff } from 'cockatiel';
import { OpCode } from './wss.types.js';

/**
 * @description Bubble WebSocket 客户端（符合前端文档协议）
 */
export class BubbleClient extends BubbleAPI {
  #ws?: WebSocket;
  #subscriptions = new Map<IntentsEnum, boolean>();
  #retry?: NodeJS.Timeout;
  #heartbeat?: NodeJS.Timeout;
  #deadline?: NodeJS.Timeout;
  #backoff?: IBackoff<unknown>;
  #events: Partial<Record<keyof BubbleEventMap, (payload: any) => any>> = {};

  on<K extends keyof BubbleEventMap>(event: K, handler: (payload: BubbleEventMap[K]) => void | Promise<void>): this;
  on(event: string, handler: (payload: any) => void | Promise<void>): this;
  on(event: string, handler: (payload: any) => void | Promise<void>): this {
    this.#events[event as keyof BubbleEventMap] = handler;

    return this;
  }

  sendSubscribe(events: IntentsEnum[]): void {
    if (!this.#ws && !this.#retry) { return; }
    for (const event of events) { this.#subscriptions.set(event, true); }
    this.#send({ op: OpCode.Subscribe, d: { events } });
  }

  sendUnsubscribe(events: IntentsEnum[]): void {
    if (!this.#ws && !this.#retry) { return; }
    for (const event of events) { this.#subscriptions.set(event, false); }
    this.#send({ op: OpCode.Unsubscribe, d: { events } });
  }

  stop() {
    this.#subscriptions.clear();
    clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#backoff = undefined;
    this.#release();
  }

  #release() {
    const ws = this.#ws;

    this.#ws = undefined;
    clearTimeout(this.#heartbeat);
    clearTimeout(this.#deadline);
    if (ws && ws.readyState !== WebSocket.CLOSED) { ws.terminate(); }
  }

  #reconnect() {
    if (this.#retry) { return; }
    this.#release();
    this.#backoff = this.#backoff?.next(undefined)
      ?? new ExponentialBackoff({ initialDelay: 2000, maxDelay: 30000, generator: halfJitterGenerator }).next();
    logger.warn('[ws-bubble] 连接中断，等待重试 (ms)', this.#backoff.duration);
    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      void this.connect();
    }, this.#backoff.duration);
  }

  #send(payload: unknown) {
    const ws = this.#ws;

    if (ws?.readyState !== WebSocket.OPEN) { return; }
    try {
      ws.send(JSON.stringify(payload), error => {
        if (error && ws === this.#ws) { this.#reconnect(); }
      });
    } catch {
      if (ws === this.#ws) { this.#reconnect(); }
    }
  }

  connect() {
    if (this.#ws || this.#retry) { return; }
    try {
      const value = getBubbleConfig();
      const options = { handshakeTimeout: 15000, ...value.websocket_options };

      options.headers = {
        ...options.headers,
        Authorization: `Bearer ${value.token}`,
        'X-Client': value.clientName || 'alemonjs-bot'
      };
      if (value.websocket_proxy) { options.agent = new HttpsProxyAgent(value.websocket_proxy); }
      this.#attach(new WebSocket(value.URL, options), value.intent || AIntentsEventsEnum);
    } catch {
      this.#reconnect();
    }
  }

  #attach(ws: WebSocket, events: IntentsEnum[]) {
    this.#ws = ws;
    let seq: number | null = null;
    let awaitingAck = false;
    let hello = false;
    let ready = false;
    const reconnect = () => {
      if (ws === this.#ws) { this.#reconnect(); }
    };

    ws.on('error', reconnect);
    ws.on('close', reconnect);
    ws.on('open', () => {
      if (ws !== this.#ws) { return; }
      logger.info('[ws-bubble] 打开连接');
      this.#deadline = setTimeout(reconnect, 15000);
    });
    ws.on('message', raw => {
      if (ws !== this.#ws) { return; }
      let frame;

      try {
        frame = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!frame || !Number.isInteger(frame.op)) { return; }
      const { op, d, t, s } = frame;

      if (op === OpCode.Hello) {
        if (hello) { return; }
        hello = true;
        const interval = d?.heartbeat_interval ?? 30000;

        if (!Number.isFinite(interval) || interval < 1 || interval > 2147483647) { return reconnect(); }
        clearTimeout(this.#deadline);
        if (!ready) { this.#deadline = setTimeout(reconnect, 30000); }
        const beat = () => {
          if (ws !== this.#ws) { return; }
          if (awaitingAck) { return reconnect(); }
          awaitingAck = true;
          this.#send({ op: OpCode.Heartbeat, d: seq });
          if (ws === this.#ws) { this.#heartbeat = setTimeout(beat, interval); }
        };

        beat();
      } else if (op === OpCode.HeartbeatAck) {
        awaitingAck = false;
      } else if (op === OpCode.Dispatch && typeof t === 'string') {
        if (Number.isSafeInteger(s)) { seq = s; }
        if (t === 'BOT_READY') {
          this.#backoff = undefined;
          ready = true;
          if (hello) { clearTimeout(this.#deadline); }
          const desired = new Set(events);

          for (const [event, enabled] of this.#subscriptions) {
            if (enabled) { desired.add(event); } else { desired.delete(event); }
          }
          this.#send({ op: OpCode.Subscribe, d: { events: [...desired] } });
        }
        const handler = Object.hasOwn(this.#events, t) ? this.#events[t] : undefined;

        if (typeof handler === 'function') {
          try {
            Promise.resolve(handler(d)).catch(error => logger.error('[ws-bubble] 事件处理错误', error));
          } catch (error) {
            logger.error('[ws-bubble] 事件处理错误', error);
          }
        }
      }
    });
  }
}

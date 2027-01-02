import WebSocket from 'ws';
import { logger } from 'alemonjs';
import { DCAPI } from './api.js';
import { getIntents } from './intents.js';
import { DCEventMap } from './message.js';
import { getDiscordConfig } from '../config.js';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { AvailableIntentsEventsEnum } from './types.js';
import { ExponentialBackoff, halfJitterGenerator, type IBackoff } from 'cockatiel';

/**
 * @description Discord WebSocket 客户端
 */
export class DCClient extends DCAPI {
  #ws?: WebSocket;
  #retry?: NodeJS.Timeout;
  #heartbeat?: NodeJS.Timeout;
  #deadline?: NodeJS.Timeout;
  #backoff?: IBackoff<unknown>;
  #lookup?: AbortController;
  #opening?: Promise<void>;
  #session?: { id: string; url: string; token: string };
  #resumeAttempts = 0;
  #seq: number | null = null;
  #events: {
    [K in keyof DCEventMap]?: (event: DCEventMap[K]) => any;
  } = {};

  #auth(value: ReturnType<typeof getDiscordConfig>) {
    const token = value.token;
    const intent = value.intent || AvailableIntentsEventsEnum;
    const shard = value.shard || [0, 1];

    return {
      op: 2,
      d: {
        shard: shard,
        // 验证token
        token: `Bot ${token}`,
        intents: getIntents(intent),
        properties: {
          os: process.platform,
          browser: 'alemonjs',
          device: 'alemonjs'
        }
      }
    };
  }

  on<T extends keyof DCEventMap>(key: T, val: (event: DCEventMap[T]) => any) {
    this.#events[key] = val;

    return this;
  }

  stop() {
    clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#backoff = undefined;
    this.#resetSession();
    this.#release();
  }

  #resetSession() {
    this.#session = undefined;
    this.#resumeAttempts = 0;
    this.#seq = null;
  }

  #release() {
    const ws = this.#ws;

    this.#ws = undefined;
    this.#opening = undefined;
    this.#lookup?.abort();
    this.#lookup = undefined;
    clearTimeout(this.#heartbeat);
    clearTimeout(this.#deadline);
    if (ws && ws.readyState !== WebSocket.CLOSED) { ws.terminate(); }
  }

  #reconnect() {
    if (this.#retry) { return; }
    this.#release();
    this.#backoff = this.#backoff?.next(undefined)
      ?? new ExponentialBackoff({ initialDelay: 2000, maxDelay: 30000, generator: halfJitterGenerator }).next();
    logger.warn('[ws-discord] 连接中断，等待重试 (ms)', this.#backoff.duration);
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

  connect(): Promise<void> {
    if (this.#opening !== undefined) { return this.#opening; }
    if (this.#ws || this.#retry) { return Promise.resolve(); }
    const lookup = new AbortController();

    this.#lookup = lookup;
    this.#opening = Promise.resolve().then(async () => {
      if (lookup.signal.aborted) { return; }
      try {
        const value = getDiscordConfig();

        if (this.#session && (this.#session.token !== value.token || this.#resumeAttempts >= 2)) { this.#resetSession(); }
        if (this.#session) { this.#resumeAttempts++; }
        const url = value.gatewayURL ?? this.#session?.url ?? (await this.gateway(lookup.signal))?.url;

        if (lookup.signal.aborted) { return; }
        if (!url) { throw new Error('获取网关失败'); }
        const endpoint = new URL(url);

        endpoint.searchParams.set('v', '10');
        endpoint.searchParams.set('encoding', 'json');
        const options = { handshakeTimeout: 15000, ...value.websocket_options };

        if (value.websocket_proxy) { options.agent = new HttpsProxyAgent(value.websocket_proxy); }
        this.#attach(new WebSocket(endpoint, options), value);
      } catch {
        if (!lookup.signal.aborted) { this.#reconnect(); }
      } finally {
        if (this.#lookup === lookup) {
          this.#lookup = undefined;
          this.#opening = undefined;
        }
      }
    });

    return this.#opening;
  }

  #attach(ws: WebSocket, value: ReturnType<typeof getDiscordConfig>) {
    this.#ws = ws;
    let awaitingAck = false;
    let hello = false;
    const reconnect = () => {
      if (ws === this.#ws) { this.#reconnect(); }
    };

    ws.on('error', reconnect);
    ws.on('close', code => {
      if (ws !== this.#ws) { return; }
      if ([4003, 4004, 4005, 4007, 4009].includes(code)) {
        this.#resetSession();
      }
      reconnect();
    });
    ws.on('open', () => {
      if (ws !== this.#ws) { return; }
      logger.info('[ws-discord] 打开连接');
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

      if (op === 10) {
        if (hello) { return; }
        hello = true;
        const interval = d?.heartbeat_interval;

        if (!Number.isFinite(interval) || interval < 1 || interval > 2147483647) { return reconnect(); }
        clearTimeout(this.#deadline);
        const beat = () => {
          if (ws !== this.#ws) { return; }
          if (awaitingAck) { return reconnect(); }
          awaitingAck = true;
          this.#send({ op: 1, d: this.#seq });
          if (ws === this.#ws) { this.#heartbeat = setTimeout(beat, interval); }
        };

        beat();
        if (ws !== this.#ws) { return; }
        this.#deadline = setTimeout(reconnect, 30000);
        try {
          const auth = this.#auth(value);

          this.#send(this.#session && this.#seq !== null
            ? { op: 6, d: { token: auth.d.token, session_id: this.#session.id, seq: this.#seq } }
            : auth);
        } catch {
          reconnect();
        }
      } else if (op === 11) {
        awaitingAck = false;
      } else if (op === 1) {
        this.#send({ op: 1, d: this.#seq });
      } else if (op === 7 || op === 9) {
        if (op === 9 && !d) {
          this.#resetSession();
        }
        reconnect();
      } else if (op === 0 && typeof t === 'string') {
        if (Number.isSafeInteger(s)) { this.#seq = s; }
        if (t === 'READY' || t === 'RESUMED') {
          clearTimeout(this.#deadline);
          this.#backoff = undefined;
          this.#resumeAttempts = 0;
          if (t === 'READY' && d?.session_id && this.#seq !== null) {
            // Never forward credentials to an arbitrary host supplied by a dispatch.
            let url = ws.url;

            if (typeof d.resume_gateway_url === 'string' && URL.canParse(d.resume_gateway_url)) {
              const resume = new URL(d.resume_gateway_url);

              if (resume.origin === new URL(ws.url).origin
                || (resume.protocol === 'wss:' && resume.hostname.endsWith('.discord.gg'))) { url = resume.href; }
            }
            this.#session = { id: d.session_id, url, token: value.token };
          }
        }
        const handler = Object.hasOwn(this.#events, t) ? this.#events[t] : undefined;

        if (typeof handler === 'function') {
          try {
            Promise.resolve(handler(d)).catch(error => logger.error('[ws-discord] 事件处理错误', error));
          } catch (error) {
            logger.error('[ws-discord] 事件处理错误', error);
          }
        }
      }
    });
  }
}

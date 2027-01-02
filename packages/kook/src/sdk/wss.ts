import WebSocket from 'ws';
import { ExponentialBackoff, halfJitterGenerator, type IBackoff } from 'cockatiel';
import { config } from './config.js';
import type { EventData, SystemData } from './typings.js';
import type { KOOKOptions } from './wss.types.js';
import { KOOKAPI } from './api.js';
import type { KOOKEventMap } from './message.js';
import { ConversationMap } from './conversation.js';

const freshSession = () => ({
  id: '',
  sn: 0,
  draining: false,
  pending: new Map<number, EventData | SystemData>()
});

export class KOOKClient extends KOOKAPI {
  #ws?: WebSocket;
  #lookup?: AbortController;
  #opening?: Promise<void>;
  #retry?: NodeJS.Timeout;
  #heartbeat?: NodeJS.Timeout;
  #deadline?: NodeJS.Timeout;
  #gap?: NodeJS.Timeout;
  #backoff?: IBackoff<unknown>;
  #session = freshSession();
  #gateway = '';
  #resumes = 0;
  #events: { [K in keyof KOOKEventMap]?: (event: KOOKEventMap[K]) => any } = {};

  constructor(options: KOOKOptions) {
    super(options.token);
    config.set('token', options.token);
  }

  on<T extends keyof KOOKEventMap>(key: T, val: (event: KOOKEventMap[T]) => any) {
    this.#events[key] = val;

    return this;
  }

  #error(error: unknown) {
    try {
      Promise.resolve(this.#events.ERROR?.(error)).catch(() => console.error('[kook] ERROR callback rejected'));
    } catch {
      console.error('[kook] ERROR callback failed');
    }
  }

  #resetSession() {
    this.#session.pending.clear();
    this.#session = freshSession();
    this.#resumes = 0;
    this.#gateway = '';
  }

  stop() {
    clearTimeout(this.#retry);
    this.#retry = undefined;
    this.#backoff = undefined;
    this.#release();
    this.#resetSession();
  }

  #release() {
    const ws = this.#ws;

    this.#ws = undefined;
    this.#opening = undefined;
    this.#lookup?.abort();
    this.#lookup = undefined;
    clearTimeout(this.#heartbeat);
    clearTimeout(this.#deadline);
    clearTimeout(this.#gap);
    this.#gap = undefined;
    if (ws && ws.readyState !== WebSocket.CLOSED) { ws.terminate(); }
  }

  #reconnect(fresh = false) {
    if (this.#retry) { return; }
    this.#release();
    if (fresh || !this.#session.id || this.#resumes >= 2) { this.#resetSession(); }
    this.#backoff = this.#backoff?.next(undefined)
      ?? new ExponentialBackoff({ initialDelay: 2000, maxDelay: 60000, generator: halfJitterGenerator }).next();
    const delay = this.#session.id ? 8000 * (this.#resumes + 1) : this.#backoff.duration;

    this.#retry = setTimeout(() => {
      this.#retry = undefined;
      void this.connect();
    }, delay);
  }

  connect(): Promise<void> {
    if (this.#opening !== undefined) { return this.#opening; }
    if (this.#ws || this.#retry) { return Promise.resolve(); }
    const lookup = new AbortController();

    this.#lookup = lookup;
    this.#opening = Promise.resolve().then(async () => {
      if (lookup.signal.aborted) { return; }
      try {
        let endpoint: URL;
        const resuming = !!this.#session.id;

        if (resuming) {
          this.#resumes++;
          endpoint = new URL(this.#gateway);
          endpoint.searchParams.set('resume', '1');
          endpoint.searchParams.set('session_id', this.#session.id);
          endpoint.searchParams.set('sn', String(this.#session.sn));
        } else {
          const result = await this.gateway(lookup.signal);

          if (lookup.signal.aborted) { return; }
          if (!result?.data?.url) { throw new Error('KOOK gateway unavailable'); }
          this.#gateway = result.data.url;
          endpoint = new URL(this.#gateway);
        }
        this.#attach(new WebSocket(endpoint, { handshakeTimeout: 15000 }), resuming);
      } catch (error) {
        if (lookup.signal.aborted) { return; }
        this.#reconnect();
        this.#error(error);
      } finally {
        if (this.#lookup === lookup) {
          this.#lookup = undefined;
          this.#opening = undefined;
        }
      }
    });

    return this.#opening;
  }

  // Only one consumer advances a session. A handler from a retired session
  // may finish, but cannot consume events from its replacement.
  #drain(session: ReturnType<typeof freshSession>) {
    if (session.draining) { return; }
    session.draining = true;
    try {
      while (session === this.#session) {
        const event = session.pending.get(session.sn + 1);

        if (!event) { break; }
        session.sn++;
        session.pending.delete(session.sn);
        this.#resumes = 0;
        clearTimeout(this.#gap);
        this.#gap = undefined;
        try {
          const route = ConversationMap[event.type];
          const key = event.channel_type === 'GROUP' ? route?.public(event) : route?.direct(event);

          // Dispatch by SN, but a slow handler must not block later messages or resume.
          if (key) {
            Promise.resolve(this.#events[key]?.(event)).catch(error => {
              if (session === this.#session) { this.#error(error); }
            });
          }
        } catch (error) {
          if (session === this.#session) { this.#error(error); }
        }
      }
    } finally {
      session.draining = false;
    }
    if (session === this.#session && this.#ws && session.pending.size && !this.#gap) {
      const ws = this.#ws;

      this.#gap = setTimeout(() => {
        if (ws === this.#ws && session === this.#session) { this.#reconnect(); }
      }, 6000);
    }
  }

  #attach(ws: WebSocket, resuming: boolean) {
    this.#ws = ws;
    let ready = false;
    let probes = 0;
    const reconnect = () => {
      if (ws === this.#ws) { this.#reconnect(); }
    };
    const send = (frame: object) => {
      if (ws !== this.#ws || ws.readyState !== WebSocket.OPEN) { return; }
      try {
        ws.send(JSON.stringify(frame), error => {
          if (error) { reconnect(); }
        });
      } catch {
        reconnect();
      }
    };
    const ping = () => {
      if (ws !== this.#ws) { return; }
      this.#heartbeat = setTimeout(() => {
        if (ws !== this.#ws) { return; }
        if (probes >= 2) { return reconnect(); }
        this.#heartbeat = setTimeout(ping, 2000 * ++probes);
      }, 6000);
      send({ s: 2, sn: this.#session.sn });
    };
    const schedulePing = () => {
      clearTimeout(this.#heartbeat);
      probes = 0;
      this.#heartbeat = setTimeout(ping, 30000);
    };
    const established = () => {
      clearTimeout(this.#deadline);
      // A resume acknowledgement alone does not repair a missing sequence.
      if (!this.#session.pending.size) { this.#resumes = 0; }
      this.#backoff = undefined;
      this.#drain(this.#session);
    };

    ws.on('error', error => {
      if (ws !== this.#ws) { return; }
      reconnect();
      this.#error(error);
    });
    ws.on('close', reconnect);
    ws.on('open', () => {
      if (ws === this.#ws) { this.#deadline = setTimeout(reconnect, 6000); }
    });
    ws.on('message', raw => {
      if (ws !== this.#ws) { return; }
      let frame;

      try {
        frame = JSON.parse(raw.toString('utf8'));
      } catch {
        this.#error(new Error('Invalid KOOK gateway frame'));

        return;
      }
      if (!frame || !Number.isInteger(frame.s)) { return; }
      const { s, d, sn } = frame;

      if (s === 5) { return this.#reconnect(true); }
      if (s === 1 && !ready) {
        if (d?.code !== 0) { return this.#reconnect(true); }
        ready = true;
        clearTimeout(this.#deadline);
        if (d.session_id) { this.#session.id = d.session_id; }
        schedulePing();
        if (resuming) { this.#deadline = setTimeout(reconnect, 30000); } else { established(); }
      } else if (s === 6 && resuming) {
        if (d?.session_id) { this.#session.id = d.session_id; }
        if (!ready) { schedulePing(); }
        ready = true;
        established();
      } else if (s === 2) {
        send({ s: 3 });
      } else if (s === 3 && ready) {
        schedulePing();
      } else if (s === 0 && ready && d && Number.isSafeInteger(sn)) {
        const session = this.#session;

        if (sn <= session.sn || session.pending.has(sn)) { return; }
        if (session.pending.size >= 1024 && sn !== session.sn + 1) { return reconnect(); }
        session.pending.set(sn, d);
        this.#drain(session);
      }
    });
  }
}

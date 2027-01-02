import { mkdir, readFile, unlink } from 'node:fs/promises';
import { retryFileOperation, withFileQueue, writeAtomicFile } from 'alemonjs/file-storage';
import { dirname, join } from 'node:path';

export type PersistedSession = { botId: string; sessionId: string; sequence: number };

export interface SessionStore {
  load(botId: string): Promise<PersistedSession | null>;
  save(session: PersistedSession): Promise<void>;
  clear(botId: string): Promise<void>;
}

/** Default store. Sessions contain no access token or application secret. */
export class FileSessionStore implements SessionStore {
  #generations = new Map<string, number>();

  constructor(private readonly root = join(process.cwd(), '.data', 'qq-bot', 'sessions')) {}

  #path(botId: string) {
    return join(this.root, `${encodeURIComponent(botId)}.json`);
  }

  async load(botId: string): Promise<PersistedSession | null> {
    try {
      const value = JSON.parse(await readFile(this.#path(botId), 'utf8')) as PersistedSession;

      return value?.botId === botId && typeof value.sessionId === 'string' && Number.isFinite(value.sequence) ? value : null;
    } catch {
      return null;
    }
  }

  async save(session: PersistedSession) {
    const generation = this.#generations.get(session.botId) || 0;

    await withFileQueue(this.#path(session.botId), async () => {
      // An invalid-session clear happened after this save was scheduled.
      if (generation !== (this.#generations.get(session.botId) || 0)) { return; }
      const path = this.#path(session.botId);

      await mkdir(dirname(path), { recursive: true });
      await writeAtomicFile(path, JSON.stringify(session));
    });
  }

  async clear(botId: string) {
    this.#generations.set(botId, (this.#generations.get(botId) || 0) + 1);
    await withFileQueue(this.#path(botId), async () => {
      await retryFileOperation(() => unlink(this.#path(botId))).catch(error => {
        if (error.code !== 'ENOENT') { throw error; }
      });
    });
  }
}

type Update = { botId: string; session: PersistedSession | null };

/** One writer per gateway. Retain only the newest update while storage is busy. */
export class SessionWriter {
  #pending?: Update;
  #active?: Promise<void>;
  #timer?: NodeJS.Timeout;
  #last?: PersistedSession;
  #warnAfter = 0;
  #immediate = false;

  constructor(private readonly store: SessionStore) {}

  save(session: PersistedSession, immediate = false) {
    const last = this.#last;

    if (last && !immediate) {
      if (last.botId === session.botId && last.sessionId === session.sessionId && last.sequence === session.sequence) { return; }
    }
    this.#last = session;
    this.#pending = { botId: session.botId, session };
    this.#schedule(immediate);
  }

  clear(botId: string) {
    this.#last = undefined;
    this.#pending = { botId, session: null };
    this.#schedule(true);
  }

  #schedule(immediate: boolean) {
    if (immediate) { this.#immediate = true; }
    if (this.#active !== undefined) { return; }
    if (this.#immediate) {
      void this.#start();
    } else if (!this.#timer) {
      this.#defer(1000);
    }
  }

  #defer(ms: number) {
    this.#timer = setTimeout(() => { void this.#start(); }, ms);
    this.#timer.unref();
  }

  #start(final = false) {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const update = this.#pending;

    if (!update) { return; }
    this.#pending = undefined;
    this.#immediate = false;
    let failed = false;

    this.#active = Promise.resolve()
      .then(() => (update.session ? this.store.save(update.session) : this.store.clear(update.botId)))
      .catch(error => {
        failed = true;
        this.#pending ??= update;
        if (Date.now() >= this.#warnAfter) {
          this.#warnAfter = Date.now() + 60_000;
          console.warn('[ws-qqbot] session persistence failed', error);
        }
      })
      .finally(() => {
        this.#active = undefined;
        if (!this.#pending || (final && this.#pending === update)) { return; }
        if (this.#immediate) { void this.#start(); } else { this.#defer(failed ? 30_000 : 1000); }
      });

    return this.#active;
  }

  /** Drain in-flight work and make one final bounded attempt, including during backoff. */
  async flush() {
    while (this.#active !== undefined) { await this.#active; }
    await this.#start(true);
  }
}

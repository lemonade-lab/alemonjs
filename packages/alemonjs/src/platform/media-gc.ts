import { localProcessAlive, withMediaLock } from './media-coordination.js';
import { mediaGCPolicy, mediaWatermark } from './media-policy.js';
import type { MediaCapability } from '../types/media-resource.js';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { withFileQueue, writeAtomicFile } from '../file-storage.js';

// Registrations can be replaced while requests using the old one are still in flight.
type Handle = { id: string; reference: string };
class Scope<R extends Handle> {
  revision = 0;
  running = 0;
  readonly waiters: Array<() => void> = [];
  sweep?: Promise<number>;
  rescue?: Promise<number>;
  learned?: { maxItems: number; until: number };
  observed?: number;
  target?: number;
  blockedUntil = 0;
  readonly unconfirmed = new Map<string, number>();
  readonly active = new Map<string, number>();
  readonly pending = new Map<string, Promise<R>>();
  readonly removing = new Set<string>();
}
const scopes = new Map<string, WeakRef<Scope<Handle>>>();
const cleanup = new FinalizationRegistry<string>(file => {
  if (!scopes.get(file)?.deref()) scopes.delete(file);
});
function sharedScope<R extends Handle>(file: string) {
  const existing = scopes.get(file)?.deref();
  if (existing) return existing as Scope<R>;
  const scope = new Scope<R>();
  scopes.set(file, new WeakRef(scope));
  cleanup.register(scope, file);
  return scope;
}
const isHistorical = (key: string) => key.startsWith('remote:');
type Entry<R> = {
  resource: R;
  key: string;
  last: number;
  hits: number;
  until: number;
  protected: boolean;
  retryAfter: number;
  failures?: number;
  firstSeen?: number;
  observations?: number;
};
export type MediaCollection = 'minor' | 'major' | 'emergency';
export type MediaGCOptions<R extends Handle> = {
  /** Include the adapter, account, usage and any destination-specific scope. */
  namespace: string[];
  directory?: string;
  maxItems?: number;
  /** Supply the same declaration as media.resource.capabilities to enable automatic policy. */
  capability?: MediaCapability;
  /** Validate ownership and handle shape before accepting a persisted record. */
  owns: (resource: R) => boolean;
  validUntil: (resource: R, now: number) => number;
  isQuota: (error: unknown) => boolean;
  /** Only provide remove when deletion is safe for already delivered messages. */
  remove?: (resource: R) => Promise<void>;
  inventory?: () => Promise<R[]>;
  /** Opt in to complete, account-scoped inventory reconciliation. */
  reconcile?: {
    /** Only return a timestamp for a verified resource with reliable remote lifecycle metadata. */
    lastUsedAt: (resource: R) => number | undefined;
    takeoverHistory?: boolean;
    /** Only observe undated handles whose remote identity is independently verifiable. */
    observeUndated?: (resource: R) => boolean;
    /** A complete service outage may still allow deleting locally tracked temporary handles. */
    unavailable?: (error: unknown) => boolean;
    rateLimited?: (error: unknown) => boolean;
    protectedIds?: readonly string[];
    emergencyGraceMs?: number;
  };
  now?: () => number;
  graceMs?: number;
  idleMs?: number;
  batchSize?: number;
  onError?: (error: unknown, stage?: string) => void;
  onCollection?: (stats: {
    mode: string;
    used: number;
    limit: number;
    candidates: number;
    history: number;
    protected: number;
    goal: number;
    attempted: number;
    freed: number;
    pending: number;
    elapsedMs: number;
  }) => void;
};

/** Adapter-side pool. Only reconcile remote history for adapters with verifiable ownership.
 */
export class MediaGC<R extends Handle> {
  readonly #file: string;
  readonly #entries = new Map<string, Entry<R>>();
  readonly #scope: Scope<R>;
  readonly #now: () => number;
  readonly #grace: number;
  readonly #idle: number;
  readonly #batch: number;
  #revision = -1;
  #timer?: NodeJS.Timeout;
  #deadline = Infinity;
  #closed = false;
  #arrivals: number[] = [];
  #uploadMs = 1000;
  #deleteMs = 500;
  #observedFailureCount = 0;
  #leases: Record<string, string[]> = {};
  get #managed() {
    return !!this.options.reconcile && this.#policy?.remote === 'pressure' && this.#policy.maxItems >= 10 && !!this.options.remove;
  }
  #held(ref: string) {
    return this.#scope.active.has(ref) || Object.entries(this.#leases).some(([pid, refs]) => pid !== String(process.pid) && refs.includes(ref));
  }
  #inventoryError(error: unknown) {
    if (this.options.reconcile?.rateLimited?.(error)) this.#scope.blockedUntil = this.#now() + 30000;
    this.#cooldown = this.#now() + Math.min(60000, 1000 * 2 ** Math.min(this.#observedFailureCount++, 6));
    this.options.onError?.(error, 'inventory');
  }
  #cooldown = 0;
  #initialized = false;
  readonly #policy?: ReturnType<typeof mediaGCPolicy>;

  get policy() {
    const learned = this.#scope.learned && this.#scope.learned.until > this.#now() ? this.#scope.learned : undefined;

    return {
      remote: !this.options.remove ? 'off' : learned ? 'pressure' : this.#policy?.remote ?? 'legacy',
      maxItems: learned?.maxItems ?? (this.#policy ? this.#policy.maxItems : this.options.maxItems),
      learnedUntil: learned?.until
    } as const;
  }

  #remoteEnabled() {
    const mode = this.policy.remote;

    return !this.#policy || mode === 'pressure';
  }

  #validUntil(resource: R, now: number) {
    const until = this.options.validUntil(resource, now);

    if (!this.#policy) {
      return until;
    }
    const expiration = (resource as R & { expiration?: MediaCapability['expiration'] }).expiration;
    const defaults = this.#policy.expiration;
    const seconds = expiration?.windowSeconds ?? defaults?.windowSeconds;

    return Math.min(until, expiration?.expiresAt ?? Infinity, defaults?.expiresAt ?? Infinity, seconds === undefined ? Infinity : now + seconds * 1000);
  }

  constructor(private readonly options: MediaGCOptions<R>) {
    if (!options.namespace.length || options.namespace.some(s => !s)) throw new Error('Missing media scope');
    const id = createHash('sha256').update(JSON.stringify(options.namespace)).digest('hex');
    this.#file = resolve(options.directory ?? join(process.cwd(), '.data', 'media-gc'), id + '.json');
    this.#scope = sharedScope<R>(this.#file);
    if (options.capability) {
      this.#policy = mediaGCPolicy(options.capability);
    }
    this.#now = options.now ?? (() => Date.now());
    this.#grace = options.graceMs ?? 30000;
    this.#idle = options.idleMs ?? 600000;
    this.#batch = Math.max(1, Math.min(16, options.batchSize ?? 4));
  }

  async #load() {
    const version = this.#scope.revision;
    if (!this.#managed && this.#revision === version) return;
    this.#leases = {};
    this.#revision = version;
    this.#entries.clear();
    try {
      const data = JSON.parse(await readFile(this.#file, 'utf8'));
      if (data?.version !== 1 || !Array.isArray(data.entries) || JSON.stringify(data.namespace) !== JSON.stringify(this.options.namespace)) {
        if (this.#managed) throw new Error('Unexpected media index version or namespace');
        return;
      }
      if (this.#managed && data.leases) {
        for (const [pid, refs] of Object.entries(data.leases)) {
          if (/^\d+$/.test(pid) && Array.isArray(refs) && refs.every(r => typeof r === 'string') && localProcessAlive(Number(pid))) this.#leases[pid] = refs;
        }
      }
      for (const e of data.entries as Entry<R>[]) {
        if (
          !e?.resource ||
          !this.options.owns(e.resource) ||
          !/^(?:remote:)?[a-f0-9]{64}$/.test(e.key) ||
          typeof e.protected !== 'boolean' ||
          ![e.last, e.hits, e.until, e.retryAfter].every(Number.isFinite) ||
          (e.until <= this.#now() && !this.options.reconcile)
        )
          continue;
        this.#entries.set(e.key, e);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.options.onError?.(error, 'index-read');
        if (this.#managed && !(error instanceof SyntaxError)) throw error;
      }
    }
  }

  #batching = false;
  #dirty = false;
  async #save(required = false) {
    if (this.#batching && !required) {
      this.#dirty = true;
      return;
    }
    this.#dirty = false;
    try {
      await mkdir(dirname(this.#file), { recursive: true, mode: 0o700 });
      if (this.#managed) {
        if (this.#scope.active.size) this.#leases[process.pid] = [...this.#scope.active.keys()];
        else Reflect.deleteProperty(this.#leases, String(process.pid));
      }
      await writeAtomicFile(
        this.#file,
        JSON.stringify({
          version: 1,
          namespace: this.options.namespace,
          entries: [...this.#entries.values()],
          ...(Object.keys(this.#leases).length && { leases: this.#leases })
        })
      );
      this.#revision++;
      this.#scope.revision = this.#revision;
    } catch (error) {
      this.options.onError?.(error, 'index-write');
      if (required) throw error;
    }
  }

  async #promote(entry: Entry<R>) {
    entry.protected = true;
    try {
      await this.#save(true);
    } catch (error) {
      entry.protected = false;
      throw error;
    }
  }

  // Share one metadata snapshot and process lock across callers already queued
  // in this turn. Transfers still run outside the metadata transaction.
  readonly #jobs: Array<{ run: () => Promise<() => void>; reject: (error: unknown) => void }> = [];
  #run<T>(task: () => Promise<T>): Promise<T> {
    if (!this.#managed)
      return withFileQueue(this.#file, async () => {
        await this.#load();
        return task();
      });
    return new Promise<T>((resolve, reject) => {
      this.#jobs.push({
        run: async () => {
          const value = await task();
          return () => resolve(value);
        },
        reject
      });
      if (this.#jobs.length > 1) return;
      void withFileQueue(this.#file, async () => {
        const jobs = this.#jobs.splice(0);
        try {
          const complete: Array<() => void> = [];
          await withMediaLock(this.#file, async () => {
            await this.#load();
            this.#batching = jobs.length > 1;
            try {
              for (const job of jobs) {
                try {
                  complete.push(await job.run());
                } catch (error) {
                  complete.push(() => job.reject(error));
                }
              }
            } finally {
              this.#batching = false;
              if (this.#dirty) await this.#save();
            }
          });
          for (const settle of complete) settle();
        } catch (error) {
          this.options.onError?.(error, 'index-lock');
          for (const job of jobs) job.reject(error);
        }
      });
    });
  }

  #schedule(delay = this.#idle) {
    if (this.#closed || !this.#entries.size) return;
    const now = this.#now();

    if (this.#policy) {
      for (const entry of this.#entries.values()) {
        if (entry.until > now) {
          delay = Math.min(delay, entry.until - now);
        }
      }
    }
    delay = Math.min(2147483647, Math.max(1000, delay));
    if (this.#timer && this.#deadline <= now + delay) {
      return;
    }
    this.#deadline = now + delay;
    clearTimeout(this.#timer);
    // A replaced adapter should not be kept alive by its own maintenance loop.
    this.#timer = setTimeout(MediaGC.#sweep, delay, new WeakRef(this));
    this.#timer.unref();
  }

  static #sweep<T extends Handle>(ref: WeakRef<MediaGC<T>>) {
    const pool = ref.deref();
    if (!pool || pool.#closed) return;
    pool.#timer = undefined;
    void pool.collect().catch(e => pool.options.onError?.(e));
  }

  // Keep earlier images alive while a multi-image message is still being prepared.
  // Abandoned preparations (e.g. another image failed) expire automatically.
  readonly #preparing = new Map<string, Set<NodeJS.Timeout>>();
  #checkAvailable(reference: string) {
    if (this.#scope.removing.has(reference)) throw new Error('Media removal in progress');
  }
  reserve(reference: string) {
    this.#checkAvailable(reference);
    const pending = this.#preparing.get(reference) ?? new Set<NodeJS.Timeout>();
    this.#preparing.set(reference, pending);
    const timer = setTimeout(() => {
      this.#consume(reference, timer);
      if (this.#managed) void this.#run(() => this.#save()).catch(error => this.options.onError?.(error, 'lease'));
    }, 300000);
    pending.add(timer.unref());
    this.#scope.active.set(reference, (this.#scope.active.get(reference) ?? 0) + 1);
  }
  #consume(ref: string, timer = this.#preparing.get(ref)?.values().next().value) {
    if (!timer) return;
    clearTimeout(timer);
    const pending = this.#preparing.get(ref);
    if (!pending?.delete(timer)) return;
    if (!pending.size) this.#preparing.delete(ref);
    this.#release(ref);
  }
  #release(ref: string) {
    const n = (this.#scope.active.get(ref) ?? 1) - 1;
    if (n) this.#scope.active.set(ref, n);
    else this.#scope.active.delete(ref);
  }

  /** Count actual live tasks, even when two messages reuse one reference. */
  async hold(references: Iterable<string>) {
    const refs = new Set(references);
    for (const ref of refs) this.#checkAvailable(ref);
    for (const ref of refs) {
      this.#consume(ref);
      this.#scope.active.set(ref, (this.#scope.active.get(ref) ?? 0) + 1);
    }
    if (this.#managed && refs.size) {
      try {
        await this.#run(() => this.#save(true));
      } catch (error) {
        for (const ref of refs) this.#release(ref);
        throw error;
      }
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      await this.#run(async () => {
        for (const ref of refs) this.#release(ref);
        let changed = false;
        for (const entry of this.#entries.values())
          if (refs.has(entry.resource.reference)) {
            entry.last = this.#now();
            changed = true;
          }
        if (changed || this.#managed) await this.#save();
        this.#schedule();
      });
    };
  }

  async touch(reference: string, manual = false) {
    await this.#run(async () => {
      // Forwarding an existing reference in safe mode needs no inventory RPC.
      if (manual || this.options.reconcile?.takeoverHistory) await this.#initialize();
      for (const e of this.#entries.values())
        if (e.resource.reference === reference) {
          e.last = this.#now();
          e.hits++;
          if (manual && !e.protected) await this.#promote(e);
          else await this.#save();
          this.#schedule();
          break;
        }
    });
  }

  // Runs under the same metadata queue as resolve/collect. Never reconstruct a
  // content hash from a remote filename, and never adopt an incomplete list.
  async #refresh() {
    const policy = this.options.reconcile;

    if (!policy || !this.options.inventory || this.options.capability?.list === false) {
      return;
    }
    const inventory = await this.options.inventory();
    const remote = new Map(inventory.map(r => [r.id, r]));
    if (remote.size !== inventory.length || new Set(inventory.map(r => r.reference)).size !== inventory.length || inventory.some(r => !this.options.owns(r)))
      throw new Error('Invalid media inventory');
    const now = this.#now();
    // A 2xx DELETE is not evidence that the listing has converged. Never
    // cascade into another batch while the previous victims still appear.
    for (const [id, deadline] of this.#scope.unconfirmed) {
      if (remote.has(id) && deadline > now) throw Object.assign(new Error('Stale media inventory'), { code: 'STALE_INVENTORY' });
      this.#scope.unconfirmed.delete(id);
    }
    const next = new Map<string, Entry<R>>();
    for (const [key, e] of this.#entries) {
      const item = remote.get(e.resource.id);
      if (!item || item.reference !== e.resource.reference) continue;
      remote.delete(item.id);
      const last = policy.lastUsedAt(item);
      if (isHistorical(key) && !Number.isFinite(last) && !e.protected && !policy.observeUndated?.(item)) continue;
      const until = !Number.isFinite(last) ? e.until : this.#validUntil(item, now);
      if (!Number.isFinite(until) || until <= now) continue;
      next.set(key, {
        ...e,
        resource: item,
        until,
        ...(e.firstSeen !== undefined && { observations: (e.observations ?? 1) + 1 }),
        last: Math.max(e.last, Number.isFinite(last) ? last! : 0)
      });
    }
    // Remote-only keys are deliberately outside the source-key namespace.
    // Older versions skip them even if the deployment is rolled back.
    for (const item of remote.values()) {
      const last = policy.lastUsedAt(item);
      const until = this.#validUntil(item, now);
      if (!Number.isFinite(until) || until <= now) continue;
      const undated = !Number.isFinite(last) || !(last > 0);
      if (undated && !policy.observeUndated?.(item)) continue;
      const key = 'remote:' + createHash('sha256').update(item.reference).digest('hex');
      next.set(key, {
        key,
        resource: item,
        last: undated ? now : last,
        until,
        hits: 0,
        protected: false,
        retryAfter: 0,
        ...(undated && { firstSeen: now, observations: 1 })
      });
    }
    this.#entries.clear();
    for (const [key, e] of next) this.#entries.set(key, e);
    this.observe(inventory.length);
    this.#initialized = true;
    this.#observedFailureCount = 0;
    await this.#save();
    this.#schedule();
    return inventory;
  }

  async #initialize() {
    if (!this.#remoteEnabled() || this.#initialized || !this.options.reconcile || this.#cooldown > this.#now()) {
      return;
    }
    try {
      await this.#refresh();
    } catch (error) {
      // An unavailable list endpoint must not block ordinary uploads.
      this.#inventoryError(error);
    }
  }

  observe(used: number) {
    if (Number.isSafeInteger(used) && used >= 0) this.#scope.observed = used;
  }

  #idleFor(entry: Entry<R>) {
    if (entry.hits >= 3) return this.#idle * 6;
    return this.#managed && this.#scope.observed >= this.policy.maxItems * 0.6 ? Math.max(this.#grace, this.#idle / 2) : this.#idle;
  }

  #pressure(used = Math.max(this.#scope.observed ?? 0, this.#entries.size)) {
    if (!this.#remoteEnabled()) {
      return 0;
    }
    const limit = this.policy.maxItems ?? 256;
    const inflight = this.#scope.pending.size;
    // Bound the forecast to measured arrivals in one upload + delete window.
    // A short burst must not keep forcing major collections during idle periods.
    const since = this.#now() - this.#uploadMs - this.#deleteMs;
    this.#arrivals = this.#arrivals.filter(t => t >= since);
    const reserve = Math.max(inflight, this.#arrivals.length);
    if (this.#managed) {
      const mark = mediaWatermark(limit, used, reserve);
      if (this.#scope.target !== undefined && used <= this.#scope.target) this.#scope.target = undefined;
      return Math.max(mark.deficit, used - (this.#scope.target ?? limit));
    }
    return Math.max(0, used + reserve - limit);
  }

  async resolve(identity: string, create: () => Promise<R>, manual = false, onReuse?: () => void): Promise<R> {
    const key = createHash('sha256').update(identity).digest('hex');
    const result = await this.#run(async () => {
      await this.#initialize();
      const now = this.#now();
      const entry = this.#entries.get(key);
      if (entry && entry.until > now) {
        entry.last = now;
        entry.hits++;
        if (manual && !entry.protected) await this.#promote(entry);
        else await this.#save();
        this.#schedule();
        return { hit: true, task: Promise.resolve(entry.resource) };
      }
      if (entry) this.#entries.delete(key);
      const pending = this.#scope.pending.get(key);
      if (pending !== undefined) return { hit: true, task: pending };
      if (this.#policy?.maxItems === 0) {
        throw new Error('Media storage capacity is zero');
      }
      if (this.#scope.pending.size >= (this.#managed ? 256 : this.policy.maxItems ?? 256)) {
        throw new Error('Too many concurrent material uploads');
      }
      if (this.#remoteEnabled()) {
        this.#arrivals.push(now);
      }
      // Do not hold the metadata queue while transferring bytes.
      const task = this.#admit(key, create, manual).finally(() => this.#scope.pending.delete(key));
      this.#scope.pending.set(key, task);
      return { hit: false, task };
    });
    const resource = await result.task;
    if (result.hit) {
      onReuse?.();
      if (manual)
        await this.#run(async () => {
          const existing = this.#entries.get(key);
          if (!existing || existing.resource.reference !== resource.reference) throw new Error('Media no longer available');
          if (!existing.protected) await this.#promote(existing);
        });
    }
    return structuredClone(resource);
  }

  async #admit(key: string, create: () => Promise<R>, manual: boolean) {
    if (!this.#managed) return this.#create(key, create, manual);
    const scope = this.#scope;
    if (scope.running >= 8) await new Promise<void>(resume => scope.waiters.push(resume));
    else scope.running++;
    try {
      return await this.#create(key, create, manual);
    } finally {
      const next = scope.waiters.shift();
      if (next) next();
      else scope.running--;
    }
  }

  async #create(key: string, create: () => Promise<R>, manual: boolean) {
    const scope = this.#scope;
    if (this.#pressure() > 0) {
      if (!this.#managed) await this.#collect('pressure');
      else
        await (scope.sweep ??= this.#collect('pressure').finally(() => {
          scope.sweep = undefined;
        }));
    }
    const started = this.#now();
    let resource: R;
    let observed = 0;
    try {
      resource = await create();
    } catch (error) {
      // Retry the preparation only. Never replay an actual message.
      if ((this.#policy && this.policy.remote === 'off') || !this.options.isQuota(error)) {
        throw error;
      }
      const rescue = () =>
        this.#collect('emergency', count => {
          observed = count;
        });
      if (this.#managed && scope.blockedUntil > this.#now()) throw error;
      const freed = await (this.#managed
        ? (scope.rescue ??= rescue().finally(() => {
            scope.rescue = undefined;
          }))
        : rescue());

      if (!freed) {
        if (this.#managed) scope.blockedUntil = Math.max(scope.blockedUntil, this.#now() + 1000);
        throw error;
      }
      try {
        resource = await create();
      } catch (retryError) {
        if (this.#managed && this.options.isQuota(retryError)) {
          scope.blockedUntil = this.#now() + 5000;
          scope.target = undefined;
          this.options.onError?.(retryError, 'quota-retry');
        }
        throw retryError;
      }
    }
    if (!this.options.owns(resource)) throw new Error('Invalid media ownership');
    // Do not infer a ceiling from local cache size or a generic request limit.
    if ((this.#policy?.remote === 'adaptive' || (this.#managed && observed < this.#policy.maxItems)) && observed > 0 && this.options.reconcile) {
      this.#scope.learned = { maxItems: observed, until: this.#now() + 600000 };
    }
    const now = this.#now();
    this.#uploadMs = 0.75 * this.#uploadMs + 0.25 * Math.max(1, now - started);
    await this.#run(async () => {
      const until = this.#validUntil(resource, now);
      if (this.#scope.observed !== undefined) this.#scope.observed++;
      if (this.#managed && this.#scope.observed >= this.policy.maxItems * 0.6) this.#schedule(1000);
      if (until > now && Number.isFinite(until)) {
        // Never retain unbounded cache entries for platforms without remote reclamation.
        for (const [k, e] of this.#entries) if (e.until <= now && !this.#held(e.resource.reference)) this.#entries.delete(k);
        if ((!this.options.remove || !this.#remoteEnabled()) && this.#entries.size >= (this.policy.maxItems ?? 256)) {
          const oldest = [...this.#entries.values()].filter(e => !this.#held(e.resource.reference)).sort((a, b) => a.last - b.last)[0];
          if (!oldest) return;
          this.#entries.delete(oldest.key);
        }
        for (const [other, entry] of this.#entries) {
          if (entry.resource.id === resource.id) {
            manual ||= entry.protected;
            this.#entries.delete(other);
          }
        }
        this.#entries.set(key, { key, resource, last: now, hits: 1, protected: manual, until, retryAfter: 0 });
        await this.#save();
        this.#schedule();
      }
    });
    return resource;
  }

  async forget(reference: string) {
    await this.#run(async () => {
      for (const [key, e] of this.#entries) if (e.resource.reference === reference) this.#entries.delete(key);
      await this.#save();
    });
  }

  collect(mode: MediaCollection = 'minor') {
    return this.#collect(mode);
  }

  #collect(mode: MediaCollection | 'pressure', onInventory?: (count: number) => void) {
    return this.#run(async () => {
      const now = this.#now();
      const policy = this.options.reconcile;
      const urgent = mode === 'emergency';
      let snapshot: R[] | undefined;
      const limit = this.policy.maxItems ?? Infinity;
      const takeover = this.#policy?.remote !== 'adaptive' && policy?.takeoverHistory === true;
      let localOnly = false;
      const quota = urgent && !!onInventory;
      const start = Date.now();

      if (this.#policy) {
        let expired = false;
        for (const [key, e] of this.#entries) {
          if (this.#held(e.resource.reference) || this.#scope.pending.has(key)) continue;
          if (e.until <= now && !(policy && e.protected)) {
            this.#entries.delete(key);
            expired = true;
          }
        }
        if (expired) {
          await this.#save();
        }
        if (!this.#remoteEnabled() && !(urgent && onInventory && this.policy.remote === 'adaptive')) {
          this.#schedule();
          return 0;
        }
      }
      if (policy) {
        if (this.#managed && this.#scope.blockedUntil > now) {
          this.#schedule(this.#scope.blockedUntil - now);
          return 0;
        }
        const pressure = this.#pressure();
        const pendingCleanup =
          urgent ||
          [...this.#entries.values()].some(e => {
            if (e.protected || policy.protectedIds?.includes(e.resource.id) || e.retryAfter > now || this.#held(e.resource.reference)) return false;
            if (isHistorical(e.key)) {
              return takeover && (this.#managed ? pressure > 0 : mode === 'pressure' && (this.#scope.observed ?? 0) >= limit);
            }
            return now - e.last >= this.#grace && (mode !== 'minor' || pressure > 0 || now - e.last >= this.#idleFor(e));
          });

        if (!pendingCleanup || !this.options.inventory || this.options.capability?.list === false || (!urgent && this.#cooldown > now)) {
          this.#schedule();
          return 0;
        }
        try {
          snapshot = await this.#refresh();
          this.#cooldown = 0;
          if (urgent && snapshot && snapshot.length < limit && Number.isFinite(limit) && !(quota && this.#managed)) return 0;
        } catch (error) {
          this.#inventoryError(error);
          this.#schedule();
          if (!quota || !this.#managed || !policy.unavailable?.(error)) return 0;
          localOnly = true;
        }
      }
      const pressure = this.#pressure();
      if (mode === 'pressure' && !pressure) return 0;
      const major = urgent || mode === 'major' || pressure > 0;
      let budget = urgent ? 1 : major ? Math.min(this.#batch, Math.max(1, pressure)) : this.#batch;
      const used = snapshot?.length ?? this.#scope.observed ?? this.#entries.size;
      if (this.#managed && (urgent || pressure > 0)) {
        const mark = mediaWatermark(limit, used, this.#scope.pending.size, urgent);
        const target = urgent ? Math.min(mark.goal, Math.floor(used * 0.55)) : used - pressure;
        budget = localOnly ? 1 : Math.min(mark.batch, Math.max(1, used - target));
        if (!localOnly) this.#scope.target = Math.min(this.#scope.target ?? limit, target);
      }
      let changed = false;
      let freed = 0;
      const candidates: Entry<R>[] = [];

      for (const [key, e] of this.#entries) {
        if (this.#held(e.resource.reference) || this.#scope.pending.has(key)) {
          continue;
        }
        if (e.until <= now) {
          this.#entries.delete(key);
          changed = true;
          continue;
        }
        const age = now - e.last;
        const historical = isHistorical(key);

        if (e.firstSeen !== undefined && ((e.observations ?? 0) < 2 || now - e.firstSeen < this.#idle)) continue;
        if (
          historical &&
          !(takeover && snapshot && (((urgent || mode === 'pressure') && snapshot.length >= limit) || (this.#managed && (quota || pressure > 0))))
        ) {
          continue;
        }
        const grace = urgent && !historical ? Math.min(this.#grace, policy?.emergencyGraceMs ?? this.#grace) : this.#grace;
        if (e.protected || policy?.protectedIds?.includes(e.resource.id) || e.retryAfter > now || age < grace || (!localOnly && this.#cooldown > now)) continue;
        // Repeated hits promote an entry. Long-idle entries age out even if once hot.
        if (!major && age < this.#idleFor(e)) continue;
        candidates.push(e);
      }
      candidates.sort((a, b) => {
        if (this.#managed) {
          const hot = Number(a.hits >= 3) - Number(b.hits >= 3);
          if (hot) return hot;
        }
        const x = isHistorical(a.key),
          y = isHistorical(b.key);
        return Number(x) - Number(y) || (x ? a.until - b.until : Number(a.hits >= 3) - Number(b.hits >= 3)) || a.last - b.last;
      });
      try {
        const canList = candidates.length && this.options.remove && this.options.capability?.list !== false;
        const inventory = snapshot ?? (canList && !localOnly ? await this.options.inventory?.() : undefined);

        if (inventory) {
          onInventory?.(inventory.length);
          this.observe(inventory.length);
          // External cleanup may have removed the pressure while we fetched the list.
          if (mode === 'pressure' || (mode === 'minor' && major)) {
            budget = Math.min(budget, this.#pressure(inventory.length));
          }
        }
        let attempts = 0;
        for (const candidate of candidates) {
          const e = this.#entries.get(candidate.key);

          if (e?.resource.reference !== candidate.resource.reference || e.last !== candidate.last || this.#held(e.resource.reference)) {
            continue;
          }
          if (inventory && !inventory.some(i => i.id === e.resource.id && i.reference === e.resource.reference)) {
            this.#entries.delete(e.key);
            changed = true;
            continue;
          }
          // Yield after a slow remote call so the waiting upload can resume.
          if (this.#managed && freed && Date.now() - start >= 1000) break;
          if (freed >= budget || attempts >= (urgent ? Math.max(budget, this.#batch) : budget)) break;
          if (attempts && this.#policy?.remote === 'adaptive') {
            break;
          }
          // Legacy policies retain the one-item takeover bound.
          if (isHistorical(e.key) && freed && !this.#managed) continue;
          attempts++;
          if (this.options.remove) {
            const start = this.#now();
            this.#scope.removing.add(e.resource.reference);
            try {
              await this.options.remove(e.resource);
            } catch (error) {
              e.failures = Math.min((e.failures ?? 0) + 1, 7);
              e.retryAfter = this.#now() + Math.min(300000, 5000 * 2 ** (e.failures - 1));
              changed = true;
              this.options.onError?.(error, 'delete');
              if (policy?.rateLimited?.(error)) {
                this.#scope.blockedUntil = now + 30000;
                this.#cooldown = now + 30000;
                break;
              }
              // A failed DELETE may have reached the platform. Verify its outcome
              // before attempting another resource, never repeat the same DELETE.
              if (policy) {
                const before = this.#scope.observed;
                const latest = await this.#refresh();
                if (!latest) break;
                if (!latest.some(r => r.id === e.resource.id)) {
                  if (before !== undefined && latest.length < before) freed++;
                  break;
                }
                if (!urgent || latest.length < limit || policy.unavailable?.(error) || policy.rateLimited?.(error)) break;
              }
              continue;
            } finally {
              this.#scope.removing.delete(e.resource.reference);
            }
            this.#deleteMs = 0.75 * this.#deleteMs + 0.25 * Math.max(1, this.#now() - start);
            freed++;
            if (this.#managed) this.#scope.unconfirmed.set(e.resource.id, this.#now() + 30000);
            if (this.#scope.observed !== undefined) this.#scope.observed = Math.max(0, this.#scope.observed - 1);
          }
          this.#entries.delete(e.key);
          changed = true;
        }
        if (attempts || urgent)
          this.options.onCollection?.({
            mode,
            used,
            limit,
            candidates: candidates.length,
            history: [...this.#entries.keys()].filter(isHistorical).length,
            protected: [...this.#entries.values()].filter(e => e.protected || policy?.protectedIds?.includes(e.resource.id) || this.#held(e.resource.reference))
              .length,
            goal: this.#scope.target ?? Math.max(0, used - budget),
            attempted: attempts,
            freed,
            pending: this.#scope.pending.size,
            elapsedMs: Date.now() - start
          });
      } catch (error) {
        this.#inventoryError(error);
      }
      if (changed) await this.#save();
      this.#schedule(freed > 0 && candidates.length > freed ? 1000 : this.#idle);
      return freed;
    });
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
  }
}

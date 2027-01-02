import { candidateOrder, inventoryLookup } from './media-candidates.js';
import { mediaCapacity, mediaConcurrency } from './media-capacity.js';
import { setTimeout as delay } from 'node:timers/promises';
import { MediaIndex } from './media-index.js';
import { withMediaLock } from './media-coordination.js';
import { mediaGCPolicy, mediaWatermark } from './media-policy.js';
import type { MediaCapability } from '../types/media-resource.js';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { withFileQueue, writeAtomicFile } from '../file-storage.js';

// Registrations can be replaced while requests using the old one are still in flight.
type Handle = { id: string; reference: string };
class CapacityError extends Error {
  readonly code = 'MEDIA_QUOTA_EXCEEDED';
  constructor() {
    super('Media safety capacity full or unverified');
  }
}

// Only these diagnostics may become counter keys. Never retain response text.
const inventoryCodes = new Set([
  'INVALID_TOTAL',
  'TOTAL_CHANGED',
  'INVALID_ITEMS',
  'INVALID_ITEM',
  'PAGE_OVERFLOW',
  'INCOMPLETE_PAGE',
  'INVALID_CURSOR',
  'REPEATED_CURSOR',
  'PAGE_LIMIT',
  'DUPLICATE_ID',
  'DUPLICATE_REFERENCE',
  'OWNER_MISMATCH',
  'LEASE_CONFLICT',
  'ETIMEDOUT',
  'ECONNABORTED',
  'ECONNRESET',
  'ECONNREFUSED',
  'EAI_AGAIN',
  'ENOTFOUND'
]);

class Scope<R extends Handle> {
  revision = 0;
  // One bounded, process-local counter set per shared account pool. No source
  // URLs, references, exception bodies or per-request samples are retained.
  readonly metrics = {
    since: Date.now(),
    requests: 0,
    cacheHits: 0,
    joined: 0,
    failures: 0,
    prepareMs: 0,
    maxPrepareMs: 0,
    collectionBatches: 0,
    emergencyBatches: 0,
    collectionReasons: { quota: 0, emergency: 0, pressure: 0, idle: 0, major: 0 },
    deleteWaves: 0,
    peakDeleteConcurrency: 0,
    deleteMs: 0,
    deleteWallMs: 0,
    reuploads5m: 0,
    reuploads1h: 0,
    resourceVerifyCount: 0,
    resourceVerifyFailed: 0,
    staleReferenceBlocked: 0,
    unknownReferenceChecked: 0,
    inventoryFailures: {} as Record<string, number>,
    lastInventoryFailure: undefined as string | undefined,
    uploads: 0,
    uploadAttempts: 0,
    platformQuotaErrors: 0,
    capacityRejected: 0,
    capacityWaits: 0,
    waitMs: 0,
    lists: 0,
    listFailures: 0,
    listMs: 0,
    skippedChecks: 0,
    deleteAttempts: 0,
    deleted: 0,
    deleteFailures: 0,
    recoveries: 0,
    recovered: 0,
    retries: 0,
    expiredScopes: 0,
    releasedScopes: 0,
    scopeMs: 0,
    lastInventory: undefined as number | undefined,
    peakInventory: 0,
    peakPending: 0
  };
  // Hashed content keys only. Bounded diagnostic history, never used for admission.
  readonly recentEvictions = new Map<string, number>();
  resolving = 0;
  running = 0;
  readonly waiters: Array<() => void> = [];
  sweep?: Promise<number>;
  // FIFO only during a quota incident. Normal transfers still run in parallel.
  recovery?: Promise<void>;
  readonly transfers = new Set<Promise<void>>();
  probe = false;
  permits = 0;
  recentDeleteUntil = 0;
  quotaFailure?: { error: unknown; until: number };
  learned?: { maxItems: number; until: number };
  observed?: number;
  target?: number;
  blockedUntil = 0;
  readonly orphaned = new Set<string>();
  readonly active = new Map<string, number>();
  readonly pendingSent = new Map<string, number>();
  readonly released = new Map<string, number>();
  readonly events = new Map<string, { started: number; refs: Set<string>; timer: NodeJS.Timeout }>();
  releaseEpoch = 0;
  readonly capacity = new Set<() => void>();
  readonly pending = new Map<string, Promise<R>>();
  readonly removing = new Set<string>();
}
const scopes = new Map<string, WeakRef<Scope<Handle>>>();
const cleanup = new FinalizationRegistry<string>(file => {
  if (!scopes.get(file)?.deref()) { scopes.delete(file); }
});

function sharedScope<R extends Handle>(file: string) {
  const existing = scopes.get(file)?.deref();

  if (existing) { return existing as Scope<R>; }
  const scope = new Scope<R>();

  scopes.set(file, new WeakRef(scope));
  cleanup.register(scope, file);

  return scope;
}
// A reporting hook must never interrupt settlement of a remote deletion wave.
function reportCollection(notify: () => unknown) {
  const failed = () => process.emitWarning('Media collection diagnostic failed', { code: 'MEDIA_GC_DIAGNOSTIC' });

  try {
    const result = notify();

    if (result) { void Promise.resolve(result).catch(failed); }
  } catch {
    failed();
  }
}

const isHistorical = (key: string) => key.startsWith('remote:');

type Entry<R> = {
  resource: R;
  key: string;
  last: number;
  hits: number;
  until: number;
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
    /** Server explicitly refused the request before creating a resource. */
    rejected?: (error: unknown) => boolean;
    protectedIds?: readonly string[];
    emergencyGraceMs?: number;
  };
  now?: () => number;
  graceMs?: number;
  idleMs?: number;
  batchSize?: number;
  capacityWaitMs?: number;
  onError?: (error: unknown, stage?: string, reason?: string) => void;
  onRecovery?: (stats: { recovered: boolean; retries: number; waitMs: number; pending: number }) => void;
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
    reason: string;
    inventoryMs: number;
    inventoryChecks: number;
    deleteWallMs: number;
    waves: number;
    peakConcurrency: number;
    failed: number;
    cacheHitRate: number;
    reuploads5m: number;
    reuploads1h: number;
    postSendProtected: number;
    staleReferenceBlocked: number;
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
  readonly #index: MediaIndex;
  #postSendUntil(ref: string) {
    const expiry = Math.max(this.#index.sent.get(ref) ?? 0, this.#scope.pendingSent.get(ref) ?? 0);

    if (!expiry) { return 0; }
    const ratio = (this.#scope.observed ?? 0) / this.policy.maxItems;
    const protection = ratio >= 0.9 ? 30000 : ratio >= 0.8 ? 60000 : ratio >= 0.7 ? 180000 : 600000;

    return expiry - 600000 + protection;
  }
  #protected(e: Entry<R>) {
    if (this.#postSendUntil(e.resource.reference) > this.#now()) { return true; }

    return !!this.options.reconcile?.protectedIds?.includes(e.resource.id) || (this.#index.grace.get(e.resource.reference) ?? 0) > this.#now();
  }
  get #managed() {
    return (
      !!this.options.reconcile
      && this.#policy?.remote === 'pressure'
      && this.#policy.maxItems > 0
      && !!this.options.remove
      && !!this.options.inventory
      && this.options.capability?.list !== false
    );
  }
  #held(ref: string) {
    return this.#scope.active.has(ref) || Object.entries(this.#index.leases).some(([pid, refs]) => pid !== String(process.pid) && refs.includes(ref));
  }
  #inventoryError(error: unknown) {
    const limited = this.options.reconcile?.rateLimited?.(error);

    if (limited) {
      this.#scope.blockedUntil = this.#now() + 30000;
    }
    this.#cooldown = this.#now() + Math.min(60000, 1000 * 2 ** Math.min(this.#observedFailureCount++, 6));
    const m = this.#scope.metrics;
    const code = (error as NodeJS.ErrnoException)?.code;
    const reason
      = code && inventoryCodes.has(code)
        ? code
        : limited
        ? 'RATE_LIMITED'
        : this.options.reconcile?.unavailable?.(error)
        ? 'UNAVAILABLE'
        : 'INVENTORY_REQUEST_FAILED';

    m.inventoryFailures[reason] = (m.inventoryFailures[reason] ?? 0) + 1;
    m.lastInventoryFailure = reason;
    reportCollection(() => this.options.onError?.(error, 'inventory', reason));
  }
  #confirmationDelay = 1000;
  #cooldown = 0;
  #initialized = false;
  readonly #policy?: ReturnType<typeof mediaGCPolicy>;

  /** Local snapshot only. No locks, disk reads, or platform calls. */
  stats() {
    const scope = this.#scope;
    const m = scope.metrics;
    const finished = m.requests - scope.resolving;

    return {
      ...m,
      inventoryFailures: { ...m.inventoryFailures },
      collectionReasons: { ...m.collectionReasons },
      meanDeleteMs: m.deleteAttempts ? m.deleteMs / m.deleteAttempts : 0,
      capacity: this.policy.capacity,
      estimatedUsed: scope.observed,
      missingItems: this.#index.capacity.missing.size,
      pendingDeletes: this.#index.capacity.deleting.size,
      postSendProtected: [...this.#index.sent.keys()].filter(ref => this.#postSendUntil(ref) > this.#now()).length,
      platformQuotaErrorRate: m.uploadAttempts ? m.platformQuotaErrors / m.uploadAttempts : 0,
      meanScopeMs: m.releasedScopes ? m.scopeMs / m.releasedScopes : 0,
      meanListMs: m.lists ? m.listMs / m.lists : 0,
      activeReferences: scope.active.size,
      activeScopes: scope.events.size,
      resolving: scope.resolving,
      pending: scope.pending.size,
      waiting: scope.capacity.size,
      cacheHitRate: m.requests ? m.cacheHits / m.requests : 0,
      reuseRate: m.requests ? (m.cacheHits + m.joined) / m.requests : 0,
      meanPrepareMs: finished ? m.prepareMs / finished : 0,
      recoveryRate: m.recoveries ? m.recovered / m.recoveries : 0
    };
  }

  get policy() {
    const learned = this.#scope.learned && this.#scope.learned.until > this.#now() ? this.#scope.learned : undefined;

    return {
      remote: !this.options.remove ? 'off' : learned ? 'pressure' : this.#policy?.remote ?? 'legacy',
      maxItems: learned?.maxItems ?? (this.#policy ? this.#policy.maxItems : this.options.maxItems),
      ...(this.#managed && { capacity: mediaCapacity(learned?.maxItems ?? this.#policy.maxItems) }),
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
    if (!options.namespace.length || options.namespace.some(s => !s)) { throw new Error('Missing media scope'); }
    const id = createHash('sha256').update(JSON.stringify(options.namespace)).digest('hex');

    this.#file = resolve(options.directory ?? join(process.cwd(), '.data', 'media-gc'), id + '.json');
    this.#scope = sharedScope<R>(this.#file);
    this.#index = new MediaIndex(this.#file, options.namespace, (error, stage) => options.onError?.(error, stage));
    if (options.capability) {
      this.#policy = mediaGCPolicy(options.capability);
    }
    this.#now = options.now ?? (() => Date.now());
    this.#grace = options.graceMs ?? 30000;
    this.#idle = options.idleMs ?? 600000;
    this.#batch = Math.max(1, Math.min(16, options.batchSize ?? 4));
  }

  #mergeSent() {
    for (const [ref, until] of this.#scope.pendingSent) {
      if (until <= this.#now()) {
        this.#scope.pendingSent.delete(ref);
      } else {
        this.#index.sent.set(ref, Math.max(until, this.#index.sent.get(ref) ?? 0));
      }
    }
  }

  async #load() {
    const version = this.#scope.revision;

    if (!this.#managed && this.#revision === version) { return; }
    this.#revision = version;
    const valid = (e: Entry<R>) => !!e?.resource
      && this.options.owns(e.resource)
      && /^(?:remote:)?[a-f0-9]{64}$/.test(e.key)
      && [e.last, e.hits, e.until, e.retryAfter].every(Number.isFinite);

    try {
      if (this.#managed) {
        const snapshot = await this.#index.load(this.#now(), valid);

        this.#mergeSent();
        const ledger = this.#index.capacity;

        if (ledger.learned?.until > this.#now() && ledger.learned.maxItems < this.#policy.maxItems) { this.#scope.learned = ledger.learned; }
        // Pending DELETEs outlive the ordinary expired-reference cache.
        for (const id of ledger.deleting.keys()) {
          const ref = ledger.known.get(id);

          if (ref && !this.#index.retired.has(ref)) { this.#index.retired.set(ref, this.#now() + 300000); }
        }
        for (const token of this.#scope.orphaned) { ledger.settle(token, this.#now(), undefined, true); }
        if (this.#scope.orphaned.size) {
          await this.#index.persist();
          this.#scope.orphaned.clear();
        }
        if (ledger.count !== undefined) { this.#scope.observed = ledger.used; }
        this.#entries.clear();
        for (const item of snapshot.entries) {
          if (ledger.deleting.has(item.resource.id) || ledger.cleared.has(item.resource.id) || this.#index.retired.has(item.resource.reference)) { continue; }
          const entry = { ...item };

          delete entry.protected;
          entry.last = Math.max(entry.last, this.#scope.released.get(entry.resource.reference) ?? entry.last);
          this.#entries.set(entry.key, entry);
        }
        if (snapshot.rebuild) { this.#initialized = false; }
        if (snapshot.migrate) {
          await this.#save(true);
          this.#schedule();
        }

        return;
      }
      this.#entries.clear();
      const data = JSON.parse(await readFile(this.#file, 'utf8'));

      if (data?.version !== 1 || !Array.isArray(data.entries) || JSON.stringify(data.namespace) !== JSON.stringify(this.options.namespace)) { return; }
      for (const e of data.entries) { if (valid(e) && (e.until > this.#now() || this.options.reconcile)) { this.#entries.set(e.key, e); } }
    } catch (error) {
      if (error.code !== 'ENOENT' || this.#managed) {
        this.options.onError?.(error, 'index-read');
        if (this.#managed) { throw error; }
      }
    }
  }

  // Reuse at most one full admission check within a single locked batch.
  #admissionChecked = false;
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
        if (this.#scope.active.size) {
          this.#index.leases[process.pid] = [...this.#scope.active.keys()];
        } else {
          Reflect.deleteProperty(this.#index.leases, String(process.pid));
        }
        this.#mergeSent();
        await this.#index.persist();
        // A newer release may have arrived while the write was in flight.
        for (const [ref, until] of this.#scope.pendingSent) {
          if ((this.#index.sent.get(ref) ?? 0) >= until) {
            this.#scope.pendingSent.delete(ref);
          }
        }
        // A durable lease is sufficient to send. A failed cache replacement
        // is repairable from inventory and must not block an active send.
        required = false;
      }
      await writeAtomicFile(
        this.#file,
        JSON.stringify({
          version: this.#managed ? 2 : 1,
          namespace: this.options.namespace,
          entries: [...this.#entries.values()]
        })
      );
      if (this.#managed) { await this.#index.migrated(); }
      this.#scope.released.clear();
      clearTimeout(this.#leaseRetry);
      this.#leaseRetry = undefined;
      this.#retryDelay = 1000;
      this.#revision++;
      this.#scope.revision = this.#revision;
    } catch (error) {
      this.options.onError?.(error, 'index-write');
      if (required) { throw error; }
      this.#initialized = false;
      this.#schedule(1000);
    }
  }

  // Share one metadata snapshot and process lock across callers already queued
  // in this turn. Transfers still run outside the metadata transaction.
  readonly #jobs: Array<{ run: () => Promise<() => void>; reject: (error: unknown) => void }> = [];
  #run<T>(task: () => Promise<T>): Promise<T> {
    if (!this.#managed) {
      return withFileQueue(this.#file, async () => {
        await this.#load();

        return task();
      });
    }

    return new Promise<T>((resolve, reject) => {
      this.#jobs.push({
        run: async () => {
          const value = await task();

          return () => resolve(value);
        },
        reject
      });
      if (this.#jobs.length > 1) { return; }
      void withFileQueue(this.#file, async () => {
        const jobs = this.#jobs.splice(0);

        try {
          const complete: Array<() => void> = [];

          await withMediaLock(this.#file, async () => {
            await this.#load();
            this.#admissionChecked = false;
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
              if (this.#dirty) { await this.#save(); }
            }
          });
          for (const settle of complete) { settle(); }
        } catch (error) {
          this.options.onError?.(error, 'index-lock');
          for (const job of jobs) { job.reject(error); }
        }
      });
    });
  }

  #schedule(delay = this.#idle) {
    if (this.#closed || (!this.#entries.size && !this.#observedFailureCount)) { return; }
    const now = this.#now();

    if (this.#policy) {
      const pressure = this.#managed && this.#pressure() > 0;

      for (const entry of this.#entries.values()) {
        const post = this.#postSendUntil(entry.resource.reference);

        if (pressure && post > now) { delay = Math.min(delay, post - now); }
        if (pressure && !this.#protected(entry)) {
          const ready = Math.max(entry.retryAfter, entry.last + this.#pressureGrace(entry), (entry.firstSeen ?? -Infinity) + this.#idle);

          if (ready > now) { delay = Math.min(delay, ready - now); }
        }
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

    if (!pool || pool.#closed) { return; }
    pool.#timer = undefined;
    void pool.collect().catch(e => {
      pool.#schedule(5000);
      pool.options.onError?.(e);
    });
  }

  // Keep earlier images alive while a multi-image message is still being prepared.
  // Abandoned preparations (e.g. another image failed) expire automatically.
  readonly #preparing = new Map<string, Set<NodeJS.Timeout>>();
  #checkAvailable(reference: string) {
    if (this.#scope.removing.has(reference)) { throw new Error('Media removal in progress'); }
  }
  // The adapter owns the actual references. Event ids are scoped to this
  // account and do not retain the incoming message or its sender.
  async retainScope(id: string, reference: string) {
    this.#checkAvailable(reference);
    await this.#run(async () => {
      if (this.#index.retired.has(reference)) { throw Object.assign(new Error('Expired media reference'), { code: 'MEDIA_EXPIRED' }); }
      const events = this.#scope.events;
      let event = events.get(id);

      if (!event) {
        event = {
          started: performance.now(),
          refs: new Set(),
          timer: setTimeout(() => {
            this.#scope.metrics.expiredScopes++;
            void this.releaseScope(id).catch(error => this.#retryLease(error));
          }, 300000).unref()
        };
        events.set(id, event);
      }
      event.timer.refresh();
      if (event.refs.has(reference)) { return; }
      event.refs.add(reference);
      this.#scope.active.set(reference, (this.#scope.active.get(reference) ?? 0) + 1);
      if (this.#managed) {
        try {
          await this.#save(true);
        } catch (error) {
          event.refs.delete(reference);
          this.#release(reference);
          if (!event.refs.size) {
            clearTimeout(event.timer);
            events.delete(id);
          }
          this.#retryLease(error);
          throw error;
        }
      }
    });
  }

  async renewScope(id: string) {
    const event = this.#scope.events.get(id);

    if (!event) { return false; }
    event.timer.refresh();
    if (this.#managed) { await this.#syncReleased(); }

    return true;
  }

  async releaseScope(id: string) {
    const event = this.#scope.events.get(id);

    if (!event) { return false; }
    clearTimeout(event.timer);
    this.#scope.events.delete(id);
    this.#scope.metrics.releasedScopes++;
    this.#scope.metrics.scopeMs += performance.now() - event.started;
    for (const ref of event.refs) { this.#release(ref); }
    if (this.#managed) { await this.#syncReleased(); }
    this.#schedule(1000);

    return true;
  }

  reserve(reference: string) {
    this.#checkAvailable(reference);
    const pending = this.#preparing.get(reference) ?? new Set<NodeJS.Timeout>();

    this.#preparing.set(reference, pending);
    const timer = setTimeout(() => {
      this.#consume(reference, timer);
      if (this.#managed) { void this.#syncReleased(); }
    }, 300000);

    pending.add(timer.unref());
    this.#scope.active.set(reference, (this.#scope.active.get(reference) ?? 0) + 1);
    if (!this.#managed) { return; }
    const saved = this.#persistLease([reference]).catch(error => {
      this.#consume(reference, timer);
      void this.#syncReleased();
      throw error;
    });

    // Older callers register synchronously and do not await the returned promise.
    void saved.catch(() => {});

    return saved;
  }
  #persistLease(refs: Iterable<string>) {
    return this.#run(async () => {
      for (const ref of refs) {
        if (this.#index.retired.has(ref)) {
          this.#scope.metrics.staleReferenceBlocked++;
          throw Object.assign(new Error('Media was removed before dispatch'), { code: 'MEDIA_EXPIRED' });
        }
      }
      await this.#save(true);
    });
  }

  // Coalesce failed lease writes. Always save the current active counts, never
  // replay decrements or overwrite a newer hold with an old snapshot.
  #leaseRetry?: NodeJS.Timeout;
  #retryDelay = 1000;
  async #syncReleased() {
    try {
      await this.#run(() => this.#save(true));
    } catch (error) {
      this.#retryLease(error);
    }
  }
  #retryLease(error: unknown) {
    this.options.onError?.(error, 'lease');
    if (this.#leaseRetry || this.#closed) { return; }
    this.#leaseRetry = setTimeout(() => {
      this.#leaseRetry = undefined;
      void this.#syncReleased();
    }, this.#retryDelay).unref();
    this.#retryDelay = Math.min(this.#retryDelay * 2, 30000);
  }
  #consume(ref: string, timer = this.#preparing.get(ref)?.values().next().value) {
    if (!timer) { return; }
    clearTimeout(timer);
    const pending = this.#preparing.get(ref);

    if (!pending?.delete(timer)) { return; }
    if (!pending.size) { this.#preparing.delete(ref); }
    this.#release(ref);
  }
  #release(ref: string) {
    const n = (this.#scope.active.get(ref) ?? 1) - 1;

    if (n) { this.#scope.active.set(ref, n); } else {
      this.#scope.active.delete(ref);
      this.#scope.releaseEpoch++;
      this.#scope.capacity.values().next().value?.();
    }
  }

  /** Count actual live tasks, even when two messages reuse one reference. */
  async hold(references: Iterable<string>) {
    const refs = new Set(references);

    for (const ref of refs) { this.#checkAvailable(ref); }
    for (const ref of refs) {
      this.#scope.active.set(ref, (this.#scope.active.get(ref) ?? 0) + 1);
      this.#consume(ref);
    }
    if (this.#managed && refs.size) {
      try {
        await this.#persistLease(refs);
      } catch (error) {
        for (const ref of refs) { this.#release(ref); }
        void this.#syncReleased();
        throw error;
      }
    }
    let released = false;
    const drop = () => {
      if (released) { return; }
      released = true;
      for (const ref of refs) {
        this.#release(ref);
        if (this.#managed) { this.#scope.released.set(ref, this.#now()); }
      }
    };
    let releasing: Promise<void> | undefined;

    return (sent = false) => {
      if (releasing !== undefined) {
        return releasing;
      }
      if (sent && this.#managed && !released) {
        const until = this.#now() + 600000;

        for (const ref of refs) {
          this.#scope.pendingSent.set(ref, Math.max(until, this.#scope.pendingSent.get(ref) ?? 0));
        }
      }

      return (releasing = this.#run(async () => {
        drop();
        let changed = false;

        for (const entry of this.#entries.values()) {
          if (refs.has(entry.resource.reference)) {
            entry.last = this.#now();
            changed = true;
          }
        }
        if (changed || this.#managed) {
          await this.#save(this.#managed);
        }
        this.#schedule();
      }).catch(error => {
        // A lock/read failure can happen before the transaction even starts.
        drop();
        if (!this.#managed) {
          throw error;
        }
        releasing = undefined;
        this.#retryLease(error);
      }));
    };
  }

  #visible(expectedId?: string) {
    const ledger = this.#index.capacity;
    const now = this.#now();
    const visible = new Set<string>();

    for (const [id, ref] of ledger.known) {
      if (expectedId && id !== expectedId) {
        continue;
      }
      if ((this.#index.validity.get(id) ?? -Infinity) <= now || this.#index.retired.has(ref)) {
        continue;
      }
      if (!ledger.missing.has(id) && !ledger.deleting.has(id) && !ledger.cleared.has(id)) {
        visible.add(ref);
      }
    }

    return visible;
  }

  #mediaExpiry(item: R, now: number) {
    const until = this.#validUntil(item, now);

    return Number.isFinite(until) ? until : 0;
  }

  // Occupancy and sendability are independent. Missing IDs retain their
  // capacity reservation even when their content key needs a new upload.
  async #verify(refs: Set<string>, generation: number, expectedId?: string) {
    if (!this.#managed || !refs.size) {
      return true;
    }
    const ledger = this.#index.capacity;
    const m = this.#scope.metrics;
    const valid = () => {
      const visible = this.#visible(expectedId);

      return [...refs].every(ref => visible.has(ref));
    };
    const now = this.#now();
    const age = now - (ledger.verifiedAt ?? -Infinity);
    const known = valid();

    if (known && age >= 0 && age < 60000) {
      return true;
    }
    // A concurrent failed read is not proof that a handle was removed.
    if (generation !== m.lists && this.#cooldown > now) {
      m.resourceVerifyFailed++;
      throw Object.assign(new Error('Cannot verify media reference'), { code: 'MEDIA_VERIFICATION_FAILED' });
    }
    if (!known) {
      m.unknownReferenceChecked++;
    }
    if (generation === m.lists && ![...refs].some(ref => this.#index.retired.has(ref))) {
      await this.#refreshReferences();
    }
    const fresh = this.#now() - (ledger.verifiedAt ?? -Infinity);

    if (fresh >= 0 && fresh < 60000 && valid()) {
      return true;
    }
    m.staleReferenceBlocked++;

    return false;
  }

  async #refreshReferences() {
    const now = this.#now();
    const m = this.#scope.metrics;

    if (this.#cooldown > now || this.#scope.blockedUntil > now) {
      m.resourceVerifyFailed++;
      throw Object.assign(new Error('Cannot verify media reference'), { code: 'MEDIA_VERIFICATION_FAILED' });
    }
    m.resourceVerifyCount++;
    try {
      await this.#refresh();
    } catch (error) {
      m.resourceVerifyFailed++;
      this.#inventoryError(error);
      throw Object.assign(new Error('Cannot verify media reference'), { code: 'MEDIA_VERIFICATION_FAILED' });
    }
  }

  /** A batch rejection does not identify the failed attachment. Recheck once
   * and evict only invalid content keys. Missing slots remain charged. */
  reconcileRejected(references: Iterable<string>) {
    const refs = new Set(references);

    if (!this.#managed || !refs.size) {
      return Promise.resolve(new Set<string>());
    }

    return this.#run(async () => {
      try {
        await this.#refreshReferences();
      } catch {
        // Preserve the original delivery error and avoid speculative eviction.
        return new Set<string>();
      }
      const visible = this.#visible();

      for (const ref of visible) {
        refs.delete(ref);
      }
      if (refs.size) {
        for (const [key, e] of this.#entries) {
          if (refs.has(e.resource.reference)) {
            this.#entries.delete(key);
          }
        }
        await this.#save();
      }

      return refs;
    });
  }

  async verifyReferences(references: Iterable<string>) {
    const refs = new Set(references);
    const generation = this.#scope.metrics.lists;

    await this.#run(async () => {
      if (!(await this.#verify(refs, generation))) { throw Object.assign(new Error('Expired media reference'), { code: 'MEDIA_EXPIRED' }); }
    });
  }

  async touch(reference: string, _manual = false, expectedId?: string) {
    const generation = this.#scope.metrics.lists;

    await this.#run(async () => {
      if (expectedId !== undefined) {
        if (!expectedId || !(await this.#verify(new Set([reference]), generation, expectedId))) { throw Object.assign(new Error('Expired media reference'), { code: 'MEDIA_EXPIRED' }); }
      } else if (this.options.reconcile?.takeoverHistory) { await this.#initialize(); }
      if (this.#index.retired.has(reference)) { throw Object.assign(new Error('Expired media reference'), { code: 'MEDIA_EXPIRED' }); }
      for (const e of this.#entries.values()) {
        if (e.resource.reference !== reference) { continue; }
        this.#hit(e, this.#now());
        await this.#save();
        this.#schedule();

        return;
      }
    });
  }

  #hit(entry: Entry<R>, now: number) {
    if (now - entry.last >= this.#idle * 6) { entry.hits = 0; }
    entry.last = now;
    entry.hits++;
  }

  // Runs under the same metadata queue as resolve/collect. Never reconstruct a
  // content hash from a remote filename, and never adopt an incomplete list.
  async #list() {
    const m = this.#scope.metrics;
    const start = performance.now();

    m.lists++;
    try {
      const items = await this.options.inventory();

      if (!Array.isArray(items)) {
        throw Object.assign(new Error('Invalid media inventory'), { code: 'INVALID_ITEMS' });
      }

      return items;
    } catch (error) {
      m.listFailures++;
      throw error;
    } finally {
      m.listMs += performance.now() - start;
    }
  }

  async #refresh() {
    const policy = this.options.reconcile;

    if (!policy || !this.options.inventory || this.options.capability?.list === false) {
      return;
    }
    let inventory = await this.#list();

    if (this.#managed && !inventory.length && this.#entries.size) {
      // An empty listing is sometimes a transient platform snapshot.
      inventory = await this.#list();
    }
    const invalid = (code: string): never => {
      this.#scope.metrics.listFailures++;
      throw Object.assign(new Error('Invalid media inventory'), { code });
    };

    if (inventory.some(r => !r)) {
      invalid('INVALID_ITEMS');
    }
    const remote = new Map(inventory.map(r => [r.id, r]));

    if (remote.size !== inventory.length) {
      invalid('DUPLICATE_ID');
    }
    if (new Set(inventory.map(r => r.reference)).size !== inventory.length) {
      invalid('DUPLICATE_REFERENCE');
    }
    if (inventory.some(r => !this.options.owns(r))) {
      invalid('OWNER_MISMATCH');
    }
    this.#scope.metrics.lastInventory = inventory.length;
    this.#scope.metrics.peakInventory = Math.max(this.#scope.metrics.peakInventory, inventory.length);
    const now = this.#now();

    // Quarantine lagging IDs. A partially converged page can still confirm other
    // slots, but never readopt a recently deleted ID as unowned history.
    if (this.#managed) {
      const ledger = this.#index.capacity;

      // Seed older ledgers from the content index on upgrade. A held
      // reference must never disappear simply because one page omitted it.
      for (const { resource } of this.#entries.values()) {
        if (!ledger.known.has(resource.id)) { ledger.known.set(resource.id, resource.reference); }
      }
      for (const [id, item] of remote) {
        const prior = ledger.known.get(id);

        if (prior && prior !== item.reference && this.#held(prior)) {
          invalid('LEASE_CONFLICT');
        }
      }
      const validity = new Map(inventory.map(item => [item.id, this.#mediaExpiry(item, now)] as const));

      ledger.reconcile(remote, now, ref => this.#held(ref));
      this.#index.validity = validity;
      for (const id of ledger.deleting.keys()) {
        const item = remote.get(id);

        if (item) { this.#index.retired.set(item.reference, now + 300000); }
        remote.delete(id);
      }
    }
    const next = new Map<string, Entry<R>>();

    for (const [key, e] of this.#entries) {
      const item = remote.get(e.resource.id);

      // A twice-empty account may have been purged. Don't send an unheld
      // stale handle in that case, but still charge the slot until verified.
      if (
        !item
        && this.#managed
        && (inventory.length || this.#held(e.resource.reference))
        && this.#index.capacity.missing.has(e.resource.id)
        && !this.#index.retired.has(e.resource.reference)
      ) {
        next.set(key, e);
        continue;
      }
      if (!item || item.reference !== e.resource.reference) { continue; }
      remote.delete(item.id);
      const last = policy.lastUsedAt(item);

      if (isHistorical(key) && !Number.isFinite(last) && !this.#protected(e) && !policy.observeUndated?.(item)) { continue; }
      const until = !Number.isFinite(last) ? e.until : this.#validUntil(item, now);

      if (!Number.isFinite(until) || until <= now) { continue; }
      next.set(key, {
        ...e,
        resource: item,
        until,
        ...(e.firstSeen !== undefined && { observations: (e.observations ?? 1) + 1 }),
        last: Math.max(e.last, Number.isFinite(last) ? last : 0)
      });
    }
    // Remote-only keys are deliberately outside the source-key namespace.
    // Older versions skip them even if the deployment is rolled back.
    for (const item of remote.values()) {
      const last = policy.lastUsedAt(item);
      const until = this.#validUntil(item, now);

      if (!Number.isFinite(until) || until <= now) { continue; }
      const undated = !Number.isFinite(last) || !(last > 0);

      if (undated && !policy.observeUndated?.(item)) { continue; }
      const key = 'remote:' + createHash('sha256').update(item.reference).digest('hex');

      next.set(key, {
        key,
        resource: item,
        last: undated ? now : last,
        until,
        hits: 0,
        retryAfter: 0,
        ...(undated && { firstSeen: now, observations: 1 })
      });
    }
    this.#entries.clear();
    for (const [key, e] of next) { this.#entries.set(key, e); }
    this.observe(this.#managed ? this.#index.capacity.used : inventory.length);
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
      return await this.#refresh();
    } catch (error) {
      // An unavailable list endpoint must not block ordinary uploads.
      this.#inventoryError(error);
      this.#schedule(this.#cooldown - this.#now());
    }
  }

  observe(used: number) {
    if (Number.isSafeInteger(used) && used >= 0) { this.#scope.observed = used; }
  }

  #pressureGrace(entry: Entry<R>, emergency = this.#managed && (this.#scope.observed ?? 0) >= this.policy.maxItems * 0.8) {
    if (this.#managed && this.options.graceMs === undefined && !isHistorical(entry.key)) {
      const ratio = (this.#scope.observed ?? 0) / this.policy.maxItems;
      const hot = entry.hits >= 3;

      if (ratio >= 0.9 || (emergency && ratio < 0.8)) { return hot ? 30000 : 5000; }
      if (ratio >= 0.8) { return hot ? 120000 : 30000; }
      if (ratio >= 0.7) { return hot ? 600000 : 120000; }
      if (ratio >= 0.6) { return hot ? 3600000 : 600000; }
      if (ratio >= 0.5) { return hot ? 7200000 : 1800000; }
    }
    if (this.#managed && entry.hits >= 3) {
      return emergency ? this.#grace : Math.max(this.#grace, Math.min(this.#idle / 2, 300000));
    }

    return emergency && !isHistorical(entry.key) ? Math.min(this.#grace, this.options.reconcile?.emergencyGraceMs ?? this.#grace) : this.#grace;
  }

  #idleFor(entry: Entry<R>) {
    if (this.#managed && this.options.idleMs === undefined && (this.#scope.observed ?? 0) < this.policy.maxItems * 0.5) {
      return entry.hits >= 3 ? 259200000 : 86400000;
    }
    if (entry.hits >= 3) { return this.#idle * 6; }

    return this.#managed && this.#scope.observed >= this.policy.maxItems * 0.5 ? Math.max(this.#grace, this.#idle / 2) : this.#idle;
  }

  #pressure(used = Math.max(this.#scope.observed ?? 0, this.#entries.size)) {
    if (!this.#remoteEnabled()) {
      return 0;
    }
    const limit = this.policy.maxItems ?? 256;
    const inflight = this.#scope.pending.size;

    if (this.#managed) {
      const mark = mediaWatermark(limit, used);

      if (!inflight && this.#scope.target !== undefined && used <= this.#scope.target) { this.#scope.target = undefined; }

      return Math.max(mark.deficit, used - (this.#scope.target ?? limit));
    }
    // Bound the forecast to measured arrivals in one upload + delete window.
    // A short burst must not keep forcing major collections during idle periods.
    const since = this.#now() - this.#uploadMs - this.#deleteMs;

    this.#arrivals = this.#arrivals.filter(t => t >= since);
    const reserve = Math.max(inflight, this.#arrivals.length);

    return Math.max(0, used + reserve - limit);
  }

  async resolve(identity: string, create: () => Promise<R>, _manual = false, onReuse?: () => void, scopeId?: string, eventScopeId?: string): Promise<R> {
    const scope = this.#scope;
    const m = scope.metrics;
    const start = performance.now();

    m.requests++;
    scope.resolving++;
    try {
      return await this.#resolve(identity, create, onReuse, scopeId, eventScopeId);
    } catch (error) {
      m.failures++;
      if (error instanceof CapacityError) { m.capacityRejected++; }
      throw error;
    } finally {
      scope.resolving--;
      const elapsed = performance.now() - start;

      m.prepareMs += elapsed;
      m.maxPrepareMs = Math.max(m.maxPrepareMs, elapsed);
    }
  }

  async #resolve(identity: string, create: () => Promise<R>, onReuse?: () => void, scopeId?: string, eventScopeId?: string) {
    const key = createHash('sha256').update(identity).digest('hex');
    const generation = this.#scope.metrics.lists;
    const result = await this.#run(async () => {
      await this.#initialize();
      const now = this.#now();
      let entry = this.#entries.get(key);

      if (entry && this.#managed) {
        const valid = await this.#verify(new Set([entry.resource.reference]), generation, entry.resource.id);

        entry = valid ? this.#entries.get(key) : undefined;
      }
      if (
        entry
        && (this.#index.retired.has(entry.resource.reference)
          || this.#index.capacity.deleting.has(entry.resource.id)
          || this.#index.capacity.cleared.has(entry.resource.id))
      ) {
        this.#entries.delete(key);
        entry = undefined;
      }
      if (entry && entry.until > now) {
        this.#hit(entry, now);
        await this.#save();
        this.#schedule();

        return { hit: 'cacheHits' as const, task: Promise.resolve(entry.resource) };
      }
      if (entry) { this.#entries.delete(key); }
      const pending = this.#scope.pending.get(key);

      if (pending !== undefined) { return { hit: 'joined' as const, task: pending }; }
      if (this.#policy?.maxItems === 0) {
        throw new Error('Media storage capacity is zero');
      }
      if (this.#scope.pending.size >= (this.#managed ? 256 : this.policy.maxItems ?? 256)) {
        throw new Error('Too many concurrent material uploads');
      }
      if (!this.#managed && this.#remoteEnabled()) {
        this.#arrivals.push(now);
      }
      // Do not hold the metadata queue while transferring bytes.
      const task = this.#admit(key, create, scopeId, eventScopeId).finally(() => this.#scope.pending.delete(key));

      // Metadata is committed before #run releases the caller. A fast rejection
      // must already have a handler while waiting for that commit.
      void task.catch(() => {});
      this.#scope.pending.set(key, task);
      this.#scope.metrics.peakPending = Math.max(this.#scope.metrics.peakPending, this.#scope.pending.size);

      return { hit: false as const, task };
    });
    const resource = await result.task;

    if (result.hit) {
      this.#scope.metrics[result.hit]++;
      onReuse?.();
    }

    return structuredClone(resource);
  }

  async #admit(key: string, create: () => Promise<R>, scopeId?: string, eventScopeId?: string) {
    if (!this.#managed) { return this.#create(key, create); }
    const scope = this.#scope;
    const deadline = performance.now() + (this.options.capacityWaitMs ?? 3000);

    for (;;) {
      if (scope.running >= 8) { await new Promise<void>(resume => scope.waiters.push(resume)); } else { scope.running++; }
      const beforeRelease = scope.releaseEpoch;
      let failure: unknown;

      try {
        return await this.#create(key, create);
      } catch (error) {
        if ((!(error instanceof CapacityError) && !this.options.isQuota(error)) || scope.blockedUntil > this.#now()) { throw error; }
        failure = error;
      } finally {
        const next = scope.waiters.shift();

        if (next) { next(); } else { scope.running--; }
      }
      // No lock, recovery ticket or transfer slot is held while parked.
      // An event cannot free its own handles by waiting on itself.
      const own = scope.events.get(scopeId)?.refs;
      const parent = scope.events.get(eventScopeId)?.refs;
      const remaining = deadline - performance.now();

      if (remaining > 0 && scope.releaseEpoch !== beforeRelease) {
        scope.quotaFailure = undefined;
        continue;
      }
      if (remaining <= 0 || ![...scope.active.keys()].some(ref => !own?.has(ref) && !parent?.has(ref))) { throw failure; }
      const parked = performance.now();

      scope.metrics.capacityWaits++;
      const released = await new Promise<boolean>(resolve => {
        const wake = () => {
          clearTimeout(timer);
          scope.capacity.delete(wake);
          resolve(true);
        };
        const timer = setTimeout(() => {
          scope.capacity.delete(wake);
          resolve(false);
        }, remaining);

        scope.capacity.add(wake);
      });

      scope.metrics.waitMs += performance.now() - parked;
      if (!released) { throw failure; }
      scope.quotaFailure = undefined;
    }
  }

  async #recover(create: (observed?: number) => Promise<R>, error: unknown) {
    const scope = this.#scope;
    const start = Date.now();
    let retries = 0,
      recovered = false;
    const previous = scope.recovery;
    let unlock!: () => void;
    const ticket = (scope.recovery = new Promise<void>(done => {
      unlock = done;
    }));

    try {
      await previous;
      const failure = scope.quotaFailure;

      if (failure && failure.until > this.#now()) { throw failure.error; }
      if (scope.blockedUntil > this.#now()) {
        scope.quotaFailure = { error, until: scope.blockedUntil };
        throw error;
      }
      let observed = 0;

      // A recent proactive batch may still be propagating. A *new* full
      // inventory with different IDs, however, means external writers refilled it.
      if (!scope.permits && scope.recentDeleteUntil > this.#now() && (scope.probe || this.#index.capacity.deleting.size)) {
        const count = Math.max(1, this.#index.capacity.deleting.size);
        const inventory = await this.#run(() => this.#refresh()).catch(e => {
          this.#inventoryError(e);

          return undefined;
        });

        if (scope.blockedUntil > this.#now()) {
          scope.quotaFailure = { error, until: scope.blockedUntil };
          throw error;
        }
        if (!inventory || this.#index.capacity.deleting.size || inventory.length < this.policy.maxItems) { scope.permits = count; }
      }
      if (!scope.permits) {
        scope.permits = await this.#collect('emergency', count => {
          observed = count;
        });
        if (!scope.permits) {
          scope.probe = false;
          scope.quotaFailure = { error, until: Math.max(scope.blockedUntil, this.#now() + 1000) };
          throw error;
        }
      }
      // One permit pays for one successful preparation. Probe a delayed slot
      // without sending another DELETE or replaying a delivered message.
      scope.permits--;
      let last = error;

      for (const wait of [0, 120, 320, 640, 480]) {
        if (wait) { await delay(wait); }
        retries++;
        try {
          const resource = await create(observed);

          recovered = true;
          scope.quotaFailure = undefined;

          return resource;
        } catch (e) {
          if (e instanceof CapacityError) {
            scope.permits = 0;
            scope.probe = false;
            scope.quotaFailure = { error: e, until: this.#now() + 1000 };
            throw e;
          }
          if (!this.options.isQuota(e)) { throw e; }
          last = e;
        }
      }
      scope.probe = false;
      scope.quotaFailure = { error: last, until: this.#now() + 1000 };
      this.options.onError?.(last, 'quota-retry');
      throw last;
    } finally {
      if (scope.recovery === ticket) {
        scope.recovery = undefined;
        scope.permits = 0;
      }
      unlock();
      scope.metrics.recoveries++;
      scope.metrics.retries += retries;
      if (recovered) { scope.metrics.recovered++; }
      this.options.onRecovery?.({ recovered, retries, waitMs: Date.now() - start, pending: scope.pending.size });
    }
  }

  // Bypass this gate only for a cache hit. It applies to quota probes too.
  async #reservedUpload(create: () => Promise<R>, observed?: number) {
    const deadline = performance.now() + (this.options.capacityWaitMs ?? 3000);
    let batches = 0;
    let confirmDelay = 150;
    let token: string;

    for (;;) {
      const gate = await this.#run(async () => {
        const ledger = this.#index.capacity;
        const limit = observed ? Math.min(observed, this.policy.maxItems) : this.policy.maxItems;
        const ceiling = mediaCapacity(limit);
        const now = this.#now();

        // A damaged ledger may have lost another process's live reservation.
        if (this.#index.quietUntil > now) { throw new CapacityError(); }
        // Unconfirmed deletions still count as occupied. If we already have
        // room without them, the next sweep can confirm the entire batch.
        const mustVerify
          = ledger.count === undefined
          || ledger.used >= ceiling - 1
          || ledger.verifiedAt === undefined
          || now - ledger.verifiedAt >= 30000
          || (ledger.deleting.size > 0 && this.#scope.recovery !== undefined);

        if (!this.#admissionChecked && !mustVerify && ledger.deleting.size) { this.#scope.metrics.skippedChecks++; }
        if (!this.#admissionChecked && mustVerify) {
          if (this.#cooldown > now || this.#scope.blockedUntil > now) { throw new CapacityError(); }
          try {
            await this.#refresh();
            this.#admissionChecked = true;
          } catch (error) {
            this.#inventoryError(error);
            throw new CapacityError();
          }
        }
        if (ledger.count === undefined) { throw new CapacityError(); }
        if (ledger.used >= ceiling) {
          if (ledger.deleting.size) { return 'confirm'; }
          if (limit < this.policy.maxItems) { throw new CapacityError(); }
          if (ledger.transfers && ledger.used - ledger.transfers < ceiling) { return 'busy'; }

          return 'full';
        }
        if (ledger.transfers >= mediaConcurrency(limit, ledger.used)) { return 'busy'; }
        const ticket = ledger.reserve();

        try {
          await this.#index.persist();
        } catch (error) {
          ledger.settle(ticket, now);
          throw error;
        }

        return ticket;
      });

      if (gate === 'full') {
        if (batches++ >= 2) { throw new CapacityError(); }
        const scope = this.#scope;
        const freed = await (scope.sweep ??= (scope.recovery !== undefined ? this.#collect('emergency', () => {}) : this.#collect('pressure')).finally(() => {
          scope.sweep = undefined;
        }));

        if (!freed) { throw new CapacityError(); }
        continue;
      }
      if (gate !== 'busy' && gate !== 'confirm') {
        token = gate;
        break;
      }
      if (performance.now() >= deadline) { throw new CapacityError(); }
      const wait = gate === 'busy' ? 25 : confirmDelay;

      if (gate === 'confirm') { confirmDelay = Math.min(2000, confirmDelay * 2); }
      await delay(Math.min(wait, Math.max(0, deadline - performance.now())));
    }
    let resource: R;
    let ambiguous = true;

    try {
      this.#scope.metrics.uploadAttempts++;
      resource = await create();
      if (!this.options.owns(resource)) { throw new Error('Invalid media ownership'); }
      this.#scope.metrics.uploads++;
      ambiguous = false;

      return resource;
    } catch (error) {
      if (this.options.isQuota(error)) { this.#scope.metrics.platformQuotaErrors++; }
      ambiguous = !this.options.isQuota(error) && !this.options.reconcile?.rejected?.(error);
      throw error;
    } finally {
      try {
        await this.#run(async () => {
          const ledger = this.#index.capacity;

          ledger.settle(token, this.#now(), ambiguous ? undefined : resource?.id, ambiguous, resource?.reference);
          if (resource && !ambiguous) {
            this.#index.validity.set(resource.id, this.#mediaExpiry(resource, this.#now()));
          }
          if (resource && !ambiguous && observed > 0 && observed < this.#policy.maxItems) {
            ledger.learned = this.#scope.learned = { maxItems: Math.min(observed, this.policy.maxItems), until: this.#now() + 600000 };
          }
          await this.#index.persist();
          this.#scope.observed = ledger.used;
        });
      } catch (error) {
        this.#scope.orphaned.add(token);
        this.options.onError?.(error, 'capacity-write');
      }
    }
  }

  async #managedCreate(upload: () => Promise<R>) {
    const create = (observed?: number) => this.#reservedUpload(upload, observed);
    const scope = this.#scope;
    const incident = scope.quotaFailure;

    if (incident && scope.blockedUntil > this.#now()) { throw incident.error; }
    if (incident && incident.until > this.#now()) { await delay(Math.min(1000, incident.until - this.#now())); }
    while (scope.recovery !== undefined) { await scope.recovery; }
    if (scope.quotaFailure === incident) { scope.quotaFailure = undefined; } else if (scope.quotaFailure) { throw scope.quotaFailure.error; }
    if ((!scope.probe || scope.recentDeleteUntil <= this.#now()) && this.#pressure() > 0) {
      await (scope.sweep ??= this.#collect('pressure').finally(() => {
        scope.sweep = undefined;
      }));
    }
    // Wait for a real slot change rather than polling. Only one upload probes a
    // new batch at the high watermark; a successful preparation opens the gate.
    while (scope.recovery !== undefined || (scope.transfers.size && (scope.probe || (scope.observed ?? 0) + scope.transfers.size >= this.policy.maxItems))) {
      await (scope.recovery ?? Promise.race(scope.transfers));
    }
    if (scope.quotaFailure) { throw scope.quotaFailure.error; }
    let release!: () => void;
    const transfer = new Promise<void>(done => {
      release = done;
    });

    scope.transfers.add(transfer);
    try {
      let resource: R;

      try {
        resource = await create();
      } catch (error) {
        if (error instanceof CapacityError || !this.options.isQuota(error)) { throw error; }
        resource = await this.#recover(create, error);
      }
      scope.probe = false;

      return resource;
    } finally {
      scope.transfers.delete(transfer);
      release();
    }
  }

  async #create(key: string, create: () => Promise<R>) {
    const scope = this.#scope;
    const started = this.#now();
    let resource: R;

    if (this.#managed) { resource = await this.#managedCreate(create); } else {
      if (this.#pressure() > 0) { await this.#collect('pressure'); }
      try {
        resource = await create();
      } catch (error) {
        if (this.#policy?.remote === 'off' || !this.options.isQuota(error)) { throw error; }
        let observed = 0;
        const freed = await this.#collect('emergency', count => {
          observed = count;
        });

        if (!freed) { throw error; }
        resource = await create();
        if (this.#policy?.remote === 'adaptive' && observed > 0 && this.options.reconcile) { scope.learned = { maxItems: observed, until: this.#now() + 600000 }; }
      }
    }
    if (!this.options.owns(resource)) { throw new Error('Invalid media ownership'); }
    const now = this.#now();
    const evicted = scope.recentEvictions.get(key);

    if (evicted !== undefined) {
      if (now >= evicted && now - evicted <= 3600000) { scope.metrics.reuploads1h++; }
      if (now >= evicted && now - evicted <= 300000) {
        scope.metrics.reuploads5m++;
      }
      scope.recentEvictions.delete(key);
    }
    this.#uploadMs = 0.75 * this.#uploadMs + 0.25 * Math.max(1, now - started);
    await this.#run(async () => {
      const until = this.#validUntil(resource, now);

      if (!this.#managed && scope.observed !== undefined) { scope.observed++; }
      if (this.#managed && this.#scope.observed >= this.policy.maxItems * 0.5) { this.#schedule(1000); }
      if (until > now && Number.isFinite(until)) {
        // Never retain unbounded cache entries for platforms without remote reclamation.
        for (const [k, e] of this.#entries) { if (e.until <= now && !this.#held(e.resource.reference)) { this.#entries.delete(k); } }
        if ((!this.options.remove || !this.#remoteEnabled()) && this.#entries.size >= (this.policy.maxItems ?? 256)) {
          let oldest: Entry<R> | undefined;

          for (const entry of this.#entries.values()) {
            if ((!oldest || entry.last < oldest.last) && !this.#held(entry.resource.reference)) {
              oldest = entry;
            }
          }
          if (!oldest) { return; }
          this.#entries.delete(oldest.key);
        }
        for (const [other, entry] of this.#entries) {
          if (entry.resource.id === resource.id) {
            this.#entries.delete(other);
          }
        }
        this.#index.retired.delete(resource.reference);
        this.#entries.set(key, { key, resource, last: now, hits: 1, until, retryAfter: 0 });
        await this.#save();
        this.#schedule(this.#managed && this.#pressure() > 0 ? 1000 : this.#idle);
      }
    });

    return resource;
  }

  #removed(resource: R) {
    const { reference, id } = resource;

    this.#index.grace.delete(reference);
    this.#index.sent.delete(reference);
    this.#index.validity.delete(id);
    if (this.#managed) {
      this.#index.retired.set(reference, this.#now() + 300000);
      this.#admissionChecked = false;
      this.#index.capacity.deleting.set(id, this.#now());
      this.#scope.recentDeleteUntil = this.#now() + 2000;
    }
    for (const [key, entry] of this.#entries) { if (entry.resource.id === id || entry.resource.reference === reference) { this.#entries.delete(key); } }
  }

  /** Explicit deletion and automatic GC share the same account lock. Never
   * queue a destructive operation for later when a caller encounters a lease. */
  async delete(resource: R) {
    if (!this.options.owns(resource) || !this.options.remove) { throw new Error('Invalid media deletion'); }
    const { reference, id } = resource;
    const busy = () => Object.assign(new Error('Media resource is in use'), { code: 'MEDIA_BUSY' });

    if (this.#scope.active.has(reference)) { throw busy(); }
    await this.#run(async () => {
      const ledger = this.#index.capacity;

      if (this.#index.quietUntil > this.#now() || this.#held(reference) || this.#postSendUntil(reference) > this.#now()) {
        throw busy();
      }
      if (this.#managed) {
        if (ledger.deleting.has(id) || ledger.cleared.has(id)) { return; }
        if (!ledger.known.has(id)) { await this.#refresh(); }
        if (ledger.known.get(id) !== reference) { throw Object.assign(new Error('Unverified media identity'), { code: 'MEDIA_SCOPE_MISMATCH' }); }
      }
      if (this.#held(reference) || this.#postSendUntil(reference) > this.#now() || this.#scope.removing.has(reference)) { throw busy(); }
      if ([...this.#entries.values()].some(e => e.resource.id === id && this.#scope.pending.has(e.key))) { throw busy(); }
      this.#scope.removing.add(reference);
      try {
        await this.options.remove(resource);
        this.#removed(resource);
        await this.#save(true);
      } finally {
        this.#scope.removing.delete(reference);
      }
    });
  }

  async forget(reference: string) {
    await this.#run(async () => {
      this.#index.grace.delete(reference);
      if (this.#managed) { this.#index.retired.set(reference, this.#now() + 300000); }
      for (const [key, e] of this.#entries) { if (e.resource.reference === reference) { this.#entries.delete(key); } }
      await this.#save();
    });
  }

  collect(mode: MediaCollection = 'minor') {
    return this.#collect(mode);
  }

  #collect(mode: MediaCollection | 'pressure', onInventory?: (count: number) => void) {
    return this.#run(async () => {
      if (this.#closed) { return 0; }
      const now = this.#now();
      const policy = this.options.reconcile;
      const urgent = mode === 'emergency';
      let snapshot: R[] | undefined;
      const limit = this.policy.maxItems ?? Infinity;
      const takeover = this.#policy?.remote !== 'adaptive' && policy?.takeoverHistory === true;
      let localOnly = false;
      const quota = urgent && !!onInventory;

      if (this.#managed && this.#index.quietUntil > now) {
        this.#schedule(this.#index.quietUntil - now);

        return 0;
      }
      const start = Date.now();
      const metrics = this.#scope.metrics;
      const initialLists = metrics.lists,
        initialListMs = metrics.listMs;
      const initialFailures = metrics.deleteFailures;
      let waves = 0,
        peakConcurrency = 0,
        deleteWallMs = 0;

      if (this.#managed && !this.#initialized && !this.#entries.size && !urgent) {
        snapshot = await this.#initialize();
      }
      if (this.#policy) {
        let expired = false;

        for (const [key, e] of this.#entries) {
          if (this.#held(e.resource.reference) || this.#scope.pending.has(key)) { continue; }
          if (e.until <= now && !this.#protected(e)) {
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
        if (this.#managed
          && ((this.#scope.recovery !== undefined && !quota) || (this.#scope.quotaFailure?.until ?? 0) > now || this.#scope.blockedUntil > now)) {
          this.#schedule(this.#scope.blockedUntil - now);

          return 0;
        }
        const pressure = this.#pressure();
        const pendingCleanup
          = urgent
          || [...this.#entries.values()].some(e => {
            if (this.#protected(e) || e.retryAfter > now || this.#held(e.resource.reference)) { return false; }
            if (this.#index.capacity.missing.has(e.resource.id)) { return this.#index.capacity.needsCheck(e.resource.id, now); }
            if (isHistorical(e.key)) {
              return takeover && (this.#managed ? pressure > 0 : mode === 'pressure' && (this.#scope.observed ?? 0) >= limit);
            }

            return now - e.last >= this.#pressureGrace(e) && (mode !== 'minor' || pressure > 0 || now - e.last >= this.#idleFor(e));
          });

        if (!pendingCleanup || !this.options.inventory || this.options.capability?.list === false || (!urgent && this.#cooldown > now)) {
          this.#schedule(this.#cooldown > now && pressure ? this.#cooldown - now : this.#idle);

          return 0;
        }
        try {
          const pendingDeletes = this.#index.capacity.deleting.size;

          snapshot ??= await this.#refresh();
          if (pendingDeletes && this.#index.capacity.deleting.size === pendingDeletes) {
            this.#schedule(this.#confirmationDelay);
            this.#confirmationDelay = Math.min(60000, this.#confirmationDelay * 2);

            return 0;
          }
          this.#confirmationDelay = 1000;
          this.#cooldown = 0;
          if (urgent && snapshot && snapshot.length < (this.#managed ? mediaCapacity(limit) : limit) && Number.isFinite(limit) && !(quota && this.#managed)) {
            return 0;
          }
        } catch (error) {
          this.#inventoryError(error);
          this.#schedule();
          if (!quota || !this.#managed || !policy.unavailable?.(error)) { return 0; }
          localOnly = true;
        }
      }
      const pressure = this.#pressure();

      if (mode === 'pressure' && !pressure) { return 0; }
      const major = urgent || mode === 'major' || pressure > 0;
      let budget = urgent ? 1 : major ? Math.min(this.#batch, Math.max(1, pressure)) : this.#batch;
      const used = snapshot?.length ?? this.#scope.observed ?? this.#entries.size;

      if (this.#managed && (urgent || pressure > 0)) {
        const mark = mediaWatermark(limit, used, urgent);
        const target = urgent ? Math.min(mark.goal, Math.floor(used * 0.3)) : used - pressure;

        budget = localOnly ? 1 : Math.min(mark.batch, Math.max(1, used - target));
        if (!localOnly && this.#index.capacity.deleting.size) { budget = Math.min(budget, Math.max(0, used - target - this.#index.capacity.deleting.size)); }
        if (!localOnly) { this.#scope.target = Math.min(this.#scope.target ?? limit, target); }
      }
      const reason = quota ? 'quota' : urgent ? 'emergency' : pressure > 0 ? 'pressure' : major ? 'major' : 'idle';
      let changed = false;
      let freed = 0;
      const candidates: Entry<R>[] = [];

      for (const [key, e] of this.#entries) {
        if (this.#held(e.resource.reference) || this.#scope.pending.has(key) || this.#index.capacity.missing.has(e.resource.id)) {
          continue;
        }
        if (e.until <= now) {
          this.#entries.delete(key);
          changed = true;
          continue;
        }
        const age = now - e.last;
        const historical = isHistorical(key);

        if (e.firstSeen !== undefined && ((e.observations ?? 0) < 2 || now - e.firstSeen < this.#idle)) { continue; }
        if (
          historical
          && !(takeover && snapshot && (((urgent || mode === 'pressure') && snapshot.length >= limit) || (this.#managed && (quota || pressure > 0))))
        ) {
          continue;
        }
        const emergency = urgent || (this.#managed && used >= limit * 0.8);
        const grace = this.#pressureGrace(e, emergency);

        if (this.#protected(e) || e.retryAfter > now || age < grace || (!localOnly && this.#cooldown > now)) { continue; }
        // Repeated hits promote an entry. Long-idle entries age out even if once hot.
        if (!major && age < this.#idleFor(e)) { continue; }
        candidates.push(e);
      }

      const managed = this.#managed;
      const candidateAt = candidateOrder(candidates, (a, b) => {
        if (managed) {
          const hot = Number(a.hits >= 3) - Number(b.hits >= 3);

          if (hot) { return hot; }
        }
        const x = isHistorical(a.key),
          y = isHistorical(b.key);

        return Number(x) - Number(y) || (x ? a.until - b.until : Number(a.hits >= 3) - Number(b.hits >= 3)) || a.last - b.last;
      });

      try {
        const canList = candidates.length && this.options.remove && this.options.capability?.list !== false;
        let inventory = snapshot ?? (canList && !localOnly && this.options.inventory ? await this.#list() : undefined);

        if (inventory) {
          onInventory?.(inventory.length);
          this.observe(this.#managed ? this.#index.capacity.used : inventory.length);
          // External cleanup may have removed the pressure while we fetched the list.
          if (mode === 'pressure' || (mode === 'minor' && major)) {
            budget = Math.min(budget, this.#pressure(inventory.length));
          }
        }
        let attempts = 0;
        // Probe the endpoint with one DELETE first. Only then issue bounded waves.
        // Settle the whole wave before refreshing metadata or releasing the file lock.
        let cursor = 0;
        const maxAttempts = urgent ? Math.max(budget, this.#batch) : budget;
        const remove = this.options.remove;
        // A paginated list can consume several seconds. Only a verified high
        // inventory earns a separate launch window, never an offline fallback.
        const high = this.#managed && snapshot && snapshot.length >= limit * 0.8 && !localOnly;
        const launchUntil = high ? Math.min(start + 6000, Date.now() + 1500) : start + 1000;

        // A replacement may close this pool during listing or an in-flight wave.
        // Always settle the started wave, but never start another after close.
        while (!this.#closed && cursor < candidates.length && attempts < maxAttempts && freed < budget) {
          if (this.#managed && (freed || (high && attempts)) && Date.now() >= launchUntil) {
            break;
          }
          if (attempts && this.#policy?.remote === 'adaptive') { break; }
          const width = this.#managed && freed && !localOnly ? Math.min(3, budget - freed, maxAttempts - attempts) : 1;
          const wave: Entry<R>[] = [];
          // Do not reuse an inventory index across awaits or deletion waves.
          const listed = inventory && inventoryLookup(inventory);

          while (cursor < candidates.length && wave.length < width) {
            const candidate = candidateAt(cursor++);
            const e = this.#entries.get(candidate.key);

            if (!e) { continue; }
            if (e.resource.id !== candidate.resource.id || e.resource.reference !== candidate.resource.reference || e.last !== candidate.last) {
              continue;
            }
            if (this.#held(e.resource.reference) || this.#protected(e) || this.#scope.pending.has(e.key) || this.#index.capacity.missing.has(e.resource.id)) {
              continue;
            }
            if (isHistorical(e.key) && freed && !this.#managed) { continue; }
            if (listed && !listed(e.resource)) {
              this.#entries.delete(e.key);
              changed = true;
              continue;
            }
            wave.push(e);
          }
          if (!wave.length) { break; }
          if (!attempts && remove) {
            metrics.collectionBatches++;
            metrics.collectionReasons[reason]++;
            if (urgent) { this.#scope.metrics.emergencyBatches++; }
          }
          attempts += wave.length;
          const waveStart = performance.now();

          if (remove) {
            metrics.deleteWaves++;
            waves++;
            peakConcurrency = Math.max(peakConcurrency, wave.length);
            metrics.peakDeleteConcurrency = Math.max(metrics.peakDeleteConcurrency, wave.length);
          }
          // Keep every member reserved until the slowest sibling settles.
          for (const e of wave) {
            this.#scope.removing.add(e.resource.reference);
          }
          const results = await Promise.allSettled(
            wave.map(async e => {
              if (!remove) { return; }
              const started = this.#now();

              this.#scope.metrics.deleteAttempts++;
              const requestStart = performance.now();

              try {
                await remove(e.resource);
                metrics.deleted++;
              } finally {
                metrics.deleteMs += performance.now() - requestStart;
              }
              this.#deleteMs = 0.75 * this.#deleteMs + 0.25 * Math.max(1, this.#now() - started);
            })
          );

          if (remove) {
            const wall = performance.now() - waveStart;

            deleteWallMs += wall;
            metrics.deleteWallMs += wall;
          }
          for (const e of wave) {
            this.#scope.removing.delete(e.resource.reference);
          }
          let stop = false;
          const failed: Entry<R>[] = [];

          for (const [index, result] of results.entries()) {
            const e = wave[index];

            changed = true;
            if (result.status === 'rejected') {
              this.#scope.metrics.deleteFailures++;
              const error = result.reason;

              e.failures = Math.min((e.failures ?? 0) + 1, 7);
              e.retryAfter = this.#now() + Math.min(300000, 5000 * 2 ** (e.failures - 1));
              reportCollection(() => this.options.onError?.(error, 'delete'));
              failed.push(e);
              if (policy?.rateLimited?.(error)) {
                this.#scope.blockedUntil = this.#cooldown = this.#now() + 30000;
                stop = true;
              }
              if (policy?.unavailable?.(error)) { stop = true; }
              continue;
            }
            if (remove) {
              freed++;
              if (!isHistorical(e.key)) {
                const evictions = this.#scope.recentEvictions;

                evictions.set(e.key, this.#now());
                if (evictions.size > 512) {
                  evictions.delete(evictions.keys().next().value);
                }
              }
              this.#removed(e.resource);
              if (this.#managed && (urgent || used >= limit * 0.8)) { this.#scope.probe = true; }
              if (!this.#managed && this.#scope.observed !== undefined) { this.#scope.observed = Math.max(0, this.#scope.observed - 1); }
            }
            this.#entries.delete(e.key);
          }
          if (failed.length && policy) {
            if (this.#scope.blockedUntil > this.#now()) { break; }
            // A failed response need not mean the deletion failed. Never replay it.
            const before = this.#scope.observed;
            const latest = await this.#refresh();

            if (!latest) { break; }
            inventory = latest;
            const gone = failed.filter(e => !latest.some(r => r.id === e.resource.id)).length;

            if (gone && before !== undefined) { freed += Math.min(gone, Math.max(0, before - latest.length)); }
            if (gone || stop || !urgent || latest.length < limit) { break; }
          }
        }
        if (attempts || urgent) {
          reportCollection(() => this.options.onCollection?.({
            mode,
            used,
            limit,
            candidates: candidates.length,
            history: [...this.#entries.keys()].filter(isHistorical).length,
            protected: [...this.#entries.values()].filter(e => this.#protected(e) || this.#held(e.resource.reference)).length,
            goal: this.#scope.target ?? Math.max(0, used - budget),
            attempted: attempts,
            freed,
            pending: this.#scope.pending.size,
            reason,
            inventoryMs: Math.round(metrics.listMs - initialListMs),
            inventoryChecks: metrics.lists - initialLists,
            deleteWallMs: Math.round(deleteWallMs),
            waves,
            peakConcurrency,
            failed: metrics.deleteFailures - initialFailures,
            cacheHitRate: metrics.requests ? metrics.cacheHits / metrics.requests : 0,
            reuploads5m: metrics.reuploads5m,
            reuploads1h: metrics.reuploads1h,
            postSendProtected: this.stats().postSendProtected,
            staleReferenceBlocked: metrics.staleReferenceBlocked,
            elapsedMs: Date.now() - start
          }));
        }
      } catch (error) {
        this.#inventoryError(error);
      }
      if (changed) { await this.#save(); }
      const more = freed > 0 && candidates.length > freed;
      const retry = this.#managed && pressure > 0 && candidates.some(e => e.retryAfter > now);

      this.#schedule(more ? 1000 : retry ? 5000 : this.#idle);

      return freed;
    });
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
  }
}

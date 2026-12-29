import { mediaGCPolicy } from './media-policy.js';
import type { MediaCapability } from '../types/media-resource.js';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { withFileQueue, writeAtomicFile } from '../file-storage.js';

// Registrations can be replaced while requests using the old one are still in flight.
type Handle = { id: string; reference: string };
class Scope<R extends Handle> {
  revision = 0;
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
type Entry<R> = { resource: R; key: string; last: number; hits: number; until: number; protected: boolean; retryAfter: number };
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
    protectedIds?: readonly string[];
    emergencyGraceMs?: number;
  };
  now?: () => number;
  graceMs?: number;
  idleMs?: number;
  batchSize?: number;
  onError?: (error: unknown) => void;
};

/** Adapter-side pool. Historical references require explicit opt-in and a verified full inventory.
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
  #observed?: number;
  #cooldown = 0;
  #initialized = false;
  readonly #policy?: ReturnType<typeof mediaGCPolicy>;
  #learned?: { maxItems: number; until: number };

  get policy() {
    const learned = this.#learned && this.#learned.until > this.#now() ? this.#learned : undefined;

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
    if (this.#revision === version) return;
    this.#revision = version;
    this.#entries.clear();
    try {
      const data = JSON.parse(await readFile(this.#file, 'utf8'));
      if (data.version !== 1 || !Array.isArray(data.entries) || JSON.stringify(data.namespace) !== JSON.stringify(this.options.namespace)) return;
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
      if (error.code !== 'ENOENT') this.options.onError?.(error);
    }
  }

  async #save(required = false) {
    try {
      await mkdir(dirname(this.#file), { recursive: true, mode: 0o700 });
      await writeAtomicFile(this.#file, JSON.stringify({ version: 1, namespace: this.options.namespace, entries: [...this.#entries.values()] }));
      this.#revision++;
      this.#scope.revision = this.#revision;
    } catch (error) {
      this.options.onError?.(error);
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

  #run<T>(task: () => Promise<T>) {
    return withFileQueue(this.#file, async () => {
      await this.#load();
      return task();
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
    const timer = setTimeout(() => this.#consume(reference, timer), 300000);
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
        if (changed) await this.#save();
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
    const next = new Map<string, Entry<R>>();
    for (const [key, e] of this.#entries) {
      const item = remote.get(e.resource.id);
      if (!item || item.reference !== e.resource.reference) continue;
      remote.delete(item.id);
      const last = policy.lastUsedAt(item);
      if (isHistorical(key) && !Number.isFinite(last) && !e.protected) continue;
      const until = !Number.isFinite(last) ? e.until : this.#validUntil(item, now);
      if (!Number.isFinite(until) || until <= now) continue;
      next.set(key, { ...e, resource: item, until, last: Math.max(e.last, Number.isFinite(last) ? last! : 0) });
    }
    // Remote-only keys are deliberately outside the source-key namespace.
    // Older versions skip them even if the deployment is rolled back.
    for (const item of remote.values()) {
      const last = policy.lastUsedAt(item);
      const until = this.#validUntil(item, now);
      if (last === undefined || !Number.isFinite(last) || last <= 0 || !Number.isFinite(until) || until <= now) continue;
      const key = 'remote:' + createHash('sha256').update(item.reference).digest('hex');
      next.set(key, { key, resource: item, last, until, hits: 0, protected: false, retryAfter: 0 });
    }
    this.#entries.clear();
    for (const [key, e] of next) this.#entries.set(key, e);
    this.observe(inventory.length);
    this.#initialized = true;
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
      this.#cooldown = this.#now() + 60000;
      this.options.onError?.(error);
    }
  }

  observe(used: number) {
    if (Number.isSafeInteger(used) && used >= 0) this.#observed = used;
  }

  #pressure(used = Math.max(this.#observed ?? 0, this.#entries.size)) {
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
      if (pending) return { hit: true, task: pending };
      if (this.#policy?.maxItems === 0) {
        throw new Error('Media storage capacity is zero');
      }
      if (this.#scope.pending.size >= (this.policy.maxItems ?? 256)) {
        throw new Error('Too many concurrent material uploads');
      }
      if (this.#remoteEnabled()) {
        this.#arrivals.push(now);
      }
      // Do not hold the metadata queue while transferring bytes.
      const task = this.#create(key, create, manual).finally(() => this.#scope.pending.delete(key));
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

  async #create(key: string, create: () => Promise<R>, manual: boolean) {
    if (this.#pressure() > 0) await this.#collect('pressure');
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
      const freed = await this.#collect('emergency', count => {
        observed = count;
      });

      if (!freed) {
        throw error;
      }
      resource = await create();
    }
    if (!this.options.owns(resource)) throw new Error('Invalid media ownership');
    // Do not infer a ceiling from local cache size or a generic request limit.
    if (this.#policy?.remote === 'adaptive' && observed > 0 && this.options.reconcile) {
      this.#learned = { maxItems: observed, until: this.#now() + 600000 };
    }
    const now = this.#now();
    this.#uploadMs = 0.75 * this.#uploadMs + 0.25 * Math.max(1, now - started);
    await this.#run(async () => {
      const until = this.#validUntil(resource, now);
      if (this.#observed !== undefined) this.#observed++;
      if (until > now && Number.isFinite(until)) {
        // Never retain unbounded cache entries for platforms without remote reclamation.
        for (const [k, e] of this.#entries) if (e.until <= now && !this.#scope.active.has(e.resource.reference)) this.#entries.delete(k);
        if ((!this.options.remove || !this.#remoteEnabled()) && this.#entries.size >= (this.policy.maxItems ?? 256)) {
          const oldest = [...this.#entries.values()].filter(e => !this.#scope.active.has(e.resource.reference)).sort((a, b) => a.last - b.last)[0];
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

      if (this.#policy) {
        let expired = false;
        for (const [key, e] of this.#entries) {
          if (this.#scope.active.has(e.resource.reference) || this.#scope.pending.has(key)) continue;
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
        const pressure = this.#pressure();
        const pendingCleanup =
          urgent ||
          [...this.#entries.values()].some(e => {
            if (e.protected || policy.protectedIds?.includes(e.resource.id) || e.retryAfter > now || this.#scope.active.has(e.resource.reference)) return false;
            if (isHistorical(e.key)) {
              return takeover && mode === 'pressure' && (this.#observed ?? 0) >= limit;
            }
            return now - e.last >= this.#grace && (mode !== 'minor' || pressure > 0 || now - e.last >= this.#idle * (e.hits >= 3 ? 6 : 1));
          });

        if (!pendingCleanup || !this.options.inventory || this.options.capability?.list === false || (!urgent && this.#cooldown > now)) {
          this.#schedule();
          return 0;
        }
        try {
          snapshot = await this.#refresh();
          this.#cooldown = 0;
          if (urgent && snapshot && snapshot.length < limit && Number.isFinite(limit)) return 0;
        } catch (error) {
          this.#cooldown = now + 60000;
          this.options.onError?.(error);
          this.#schedule();

          return 0;
        }
      }
      const pressure = this.#pressure();
      if (mode === 'pressure' && !pressure) return 0;
      const major = urgent || mode === 'major' || pressure > 0;
      let budget = urgent ? 1 : major ? Math.min(this.#batch, Math.max(1, pressure)) : this.#batch;
      let changed = false;
      let freed = 0;
      const candidates: Entry<R>[] = [];

      for (const [key, e] of this.#entries) {
        if (this.#scope.active.has(e.resource.reference) || this.#scope.pending.has(key)) {
          continue;
        }
        if (e.until <= now) {
          this.#entries.delete(key);
          changed = true;
          continue;
        }
        const age = now - e.last;
        const historical = isHistorical(key);

        if (historical && !(takeover && snapshot && (urgent || mode === 'pressure') && snapshot.length >= limit)) {
          continue;
        }
        const grace = urgent && !historical ? Math.min(this.#grace, policy?.emergencyGraceMs ?? this.#grace) : this.#grace;
        if (e.protected || policy?.protectedIds?.includes(e.resource.id) || e.retryAfter > now || age < grace || this.#cooldown > now) continue;
        // Repeated hits promote an entry. Long-idle entries age out even if once hot.
        if (!major && age < this.#idle * (e.hits >= 3 ? 6 : 1)) continue;
        candidates.push(e);
      }
      candidates.sort((a, b) => {
        const x = isHistorical(a.key),
          y = isHistorical(b.key);
        return Number(x) - Number(y) || (x ? a.until - b.until : Number(a.hits >= 3) - Number(b.hits >= 3)) || a.last - b.last;
      });
      try {
        const canList = candidates.length && this.options.remove && this.options.capability?.list !== false;
        const inventory = snapshot ?? (canList ? await this.options.inventory?.() : undefined);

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

          if (e?.resource.reference !== candidate.resource.reference || e.last !== candidate.last || this.#scope.active.has(e.resource.reference)) {
            continue;
          }
          if (inventory && !inventory.some(i => i.id === e.resource.id && i.reference === e.resource.reference)) {
            this.#entries.delete(e.key);
            changed = true;
            continue;
          }
          if (freed >= budget || attempts >= (urgent ? this.#batch : budget)) continue;
          if (attempts && this.#policy?.remote === 'adaptive') {
            break;
          }
          // Never speculate on future demand by deleting untracked historical images.
          if (isHistorical(e.key) && freed) continue;
          attempts++;
          if (this.options.remove) {
            const start = this.#now();
            this.#scope.removing.add(e.resource.reference);
            try {
              await this.options.remove(e.resource);
            } catch (error) {
              e.retryAfter = this.#now() + 60000;
              changed = true;
              this.options.onError?.(error);
              // A failed DELETE may have reached the platform. Verify its outcome
              // before attempting another resource, never repeat the same DELETE.
              if (policy) {
                const before = this.#observed;
                const latest = await this.#refresh();
                if (!latest) break;
                if (!latest.some(r => r.id === e.resource.id)) {
                  if (before !== undefined && latest.length < before) freed++;
                  break;
                }
                if (!urgent || latest.length < limit) break;
              }
              continue;
            } finally {
              this.#scope.removing.delete(e.resource.reference);
            }
            this.#deleteMs = 0.75 * this.#deleteMs + 0.25 * Math.max(1, this.#now() - start);
            freed++;
            if (this.#observed !== undefined) this.#observed = Math.max(0, this.#observed - 1);
          }
          this.#entries.delete(e.key);
          changed = true;
        }
      } catch (error) {
        this.#cooldown = now + 60000;
        this.options.onError?.(error);
      }
      if (changed) await this.#save();
      this.#schedule(budget > 0 && candidates.length > budget ? 1000 : this.#idle);
      return freed;
    });
  }

  close() {
    this.#closed = true;
    clearTimeout(this.#timer);
  }
}

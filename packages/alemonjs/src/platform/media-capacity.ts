import { randomUUID } from 'node:crypto';
import { localProcessAlive } from './media-coordination.js';

export function mediaCapacity(limit: number) {
  return limit > 0 ? Math.max(1, limit - Math.ceil(limit / 10)) : 0;
}

export function mediaConcurrency(limit: number, used: number) {
  const ratio = used / limit;

  return ratio >= 0.8 ? 2 : ratio >= 0.7 ? 4 : ratio >= 0.6 ? 6 : 8;
}

type Ticket = { token: string; pid: number; uncertainUntil?: number };
// Two complete snapshots separated by a grace period are needed before
// a disappearance without a matching DELETE can return a slot.
const missingGrace = 300000;

type Snapshot = {
  cleared?: [string, number][];
  known?: [string, string][];
  missing?: [string, number][];
  verifiedAt?: number;
  learned?: { maxItems: number; until: number };
  count?: number;
  tickets: Ticket[];
  added: [string, number][];
  deleting: [string, number][];
};
const pairs = (v: unknown) => Array.isArray(v) && v.every(p => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && Number.isFinite(p[1]));

export function validCapacity(v: Snapshot) {
  return (
    v
    && (v.verifiedAt === undefined || Number.isFinite(v.verifiedAt))
    && (v.learned === undefined || (Number.isSafeInteger(v.learned?.maxItems) && v.learned.maxItems > 0 && Number.isFinite(v.learned.until)))
    && (v.count === undefined || (Number.isSafeInteger(v.count) && v.count >= 0))
    && Array.isArray(v.tickets)
    && v.tickets.every(
      t => typeof t?.token === 'string' && Number.isSafeInteger(t.pid) && t.pid > 0 && (t.uncertainUntil === undefined || Number.isFinite(t.uncertainUntil))
    )
    && (v.cleared === undefined || pairs(v.cleared))
    && (v.known === undefined || (Array.isArray(v.known) && v.known.every(p => Array.isArray(p) && p.length === 2 && p.every(x => typeof x === 'string'))))
    && (v.missing === undefined || pairs(v.missing))
    && pairs(v.added)
    && pairs(v.deleting)
  );
}

// Only mutate under the account's media lock. A reservation stays on disk
// throughout the transfer, including the gap between QQ prepare and complete.
export class MediaCapacity {
  verifiedAt?: number;
  learned?: Snapshot['learned'];
  count?: number;
  tickets: Ticket[];
  readonly cleared: Map<string, number>;
  readonly known: Map<string, string>;
  readonly missing: Map<string, number>;
  added: Map<string, number>;
  deleting: Map<string, number>;

  constructor(snapshot?: Snapshot) {
    this.count = snapshot?.count;
    this.verifiedAt = snapshot?.verifiedAt;
    this.learned = snapshot?.learned;
    this.tickets = snapshot?.tickets ?? [];
    this.cleared = new Map(snapshot?.cleared);
    this.known = new Map(snapshot?.known);
    this.missing = new Map(snapshot?.missing);
    this.added = new Map(snapshot?.added);
    this.deleting = new Map(snapshot?.deleting);
  }
  toJSON(): Snapshot {
    return {
      count: this.count,
      verifiedAt: this.verifiedAt,
      learned: this.learned,
      tickets: this.tickets,
      cleared: [...this.cleared],
      known: [...this.known],
      missing: [...this.missing],
      added: [...this.added],
      deleting: [...this.deleting]
    };
  }
  get used() {
    return (this.count ?? 0) + this.added.size + this.tickets.length;
  }
  get transfers() {
    return this.tickets.filter(t => t.uncertainUntil === undefined).length;
  }
  reserve() {
    const token = randomUUID();

    this.tickets.push({ token, pid: process.pid });

    return token;
  }
  settle(token: string, now: number, id?: string, ambiguous = false, reference?: string) {
    const current = this.tickets.find(t => t.token === token);

    if (current && ambiguous) {
      current.uncertainUntil = now + 30000;

      return;
    }
    this.tickets = this.tickets.filter(t => t.token !== token);
    if (id) {
      this.cleared.delete(id);
      this.deleting.delete(id);
      if (reference) {
        this.known.set(id, reference);
      }
      this.missing.delete(id);
      this.added.set(id, now + missingGrace);
    }
  }
  needsCheck(id: string, now: number) {
    return (this.missing.get(id) ?? Infinity) <= now;
  }
  reconcile(ids: Map<string, { reference: string }>, now: number, held: (reference: string) => boolean) {
    this.count = ids.size;
    this.verifiedAt = now;
    this.tickets = this.tickets.filter(t => {
      if (t.uncertainUntil === undefined && !localProcessAlive(t.pid)) {
        t.uncertainUntil = now + 30000;
      }

      return t.uncertainUntil === undefined || t.uncertainUntil > now;
    });
    // Count the union, not the sum: visible IDs, plus local or previously
    // verified IDs still missing from this snapshot. Include inventory-only
    // IDs even if their metadata was insufficient for a GC candidate.
    // A stale page can reintroduce an already confirmed deletion. Keep a
    // bounded record after absence, and never replay DELETE while visible.
    for (const [id, until] of this.cleared) {
      if (ids.has(id)) {
        this.deleting.set(id, now);
        this.cleared.delete(id);
      } else if (until <= now) {
        this.cleared.delete(id);
      }
    }
    for (const [id, item] of ids) {
      this.known.set(id, item.reference);
      this.missing.delete(id);
      this.added.delete(id);
    }
    for (const id of this.added.keys()) {
      if (!this.known.has(id)) {
        this.known.set(id, '');
      }
    }
    for (const [id, reference] of this.known) {
      if (ids.has(id)) {
        continue;
      }
      const deadline = this.missing.get(id);

      if (this.deleting.has(id) || (deadline !== undefined && deadline <= now && !held(reference))) {
        this.known.delete(id);
        this.missing.delete(id);
        this.added.delete(id);
        continue;
      }
      if (deadline === undefined || deadline <= now) {
        this.missing.set(id, now + missingGrace);
      }
      this.added.set(id, this.missing.get(id));
    }
    for (const id of this.deleting.keys()) {
      if (!ids.has(id)) {
        this.deleting.delete(id);
        this.cleared.set(id, now + missingGrace);
      }
    }
  }
}

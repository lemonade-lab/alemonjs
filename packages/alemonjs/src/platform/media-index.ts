import { MediaCapacity, validCapacity } from './media-capacity.js';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename } from 'node:fs/promises';
import { writeAtomicFile } from '../file-storage.js';
import { localProcessAlive } from './media-coordination.js';

type Leases = Record<string, string[]>;
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(s => typeof s === 'string' && !!s);
const timestamps = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every(Number.isFinite);

function validLeases(v: unknown): v is Leases {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.entries(v).every(([pid, refs]) => /^[1-9]\d*$/.test(pid) && strings(refs));
}

async function read(file: string) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
}

// All operations run under the same cross-process lock. Publish the recovery
// barrier before replacing an unreadable lease file. Never reinterpret newer data.
export class MediaIndex {
  readonly side: string;
  private previous?: string;
  private migrate = false;
  leases: Leases = {};
  grace = new Map<string, number>();
  validity = new Map<string, number>();
  sent = new Map<string, number>();
  retired = new Map<string, number>();
  capacity = new MediaCapacity();
  quietUntil = 0;
  constructor(private file: string, private namespace: string[], private report: (error: unknown, stage: string) => void) {
    this.side = file.slice(0, -5) + '.leases';
  }

  async load(now: number, valid: (e: any) => boolean) {
    const raw = await read(this.file);
    const side = await read(this.side);
    const parse = (raw: string | undefined) => {
      if (raw === undefined) {
        return;
      }
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    };

    const index = parse(raw);
    const state = parse(side);

    for (const [data, versions] of [
      [index, [1, 2]],
      [state, [1]]
    ] as const) {
      if (data?.version !== undefined && (!versions.includes(data.version) || JSON.stringify(data.namespace) !== JSON.stringify(this.namespace))) {
        throw new Error('Unexpected media index version or namespace');
      }
    }
    const validIndex =
      index?.version && Array.isArray(index.entries) && index.entries.every(valid) && new Set(index.entries.map(e => e.key)).size === index.entries.length;
    const validState =
      state?.version &&
      (state.capacity === undefined || validCapacity(state.capacity)) &&
      validLeases(state.leases) &&
      timestamps(state.grace) &&
      (state.validity === undefined || timestamps(state.validity)) &&
      (state.sent === undefined || timestamps(state.sent)) &&
      timestamps(state.retired) &&
      Number.isFinite(state.quietUntil);
    const legacy = index?.version === 1;
    const uncertain = !validState && (side !== undefined || (raw !== undefined && (!validIndex || !legacy || !validLeases(index.leases ?? {}))));

    this.capacity = new MediaCapacity(validState ? state.capacity : undefined);
    this.previous = validState ? side : undefined;
    this.leases = {};
    const owners = validState ? state.leases : legacy && validLeases(index.leases) ? index.leases : {};

    for (const [pid, refs] of Object.entries(owners as Leases)) {
      if (localProcessAlive(Number(pid))) {
        this.leases[pid] = refs;
      }
    }
    this.quietUntil = validState ? state.quietUntil : uncertain ? now + 300000 : 0;
    const live = (data: Record<string, number>) => new Map(Object.entries(data).filter(([, until]) => until > now));

    this.retired = live(validState ? state.retired : legacy && timestamps(index.retired) ? index.retired : {});
    // Keep expired deadlines until inventory changes. Presence alone cannot validate a reference.
    this.validity = new Map(Object.entries<number>(validState ? state.validity ?? {} : {}));
    this.sent = live(validState ? state.sent ?? {} : {});
    this.grace = live(validState ? state.grace : {});
    const pinFile = !validState ? await read(this.file + '.pins') : undefined;

    this.migrate = !!(pinFile !== undefined || legacy || (raw !== undefined && !validIndex) || (side !== undefined && !validState));
    if (!validState && (pinFile !== undefined || raw !== undefined || side !== undefined)) {
      const pins = parse(pinFile);
      const until = now + 86400000;

      if (strings(pins)) {
        for (const ref of pins) {
          this.grace.set(ref, until);
        }
      }
      if (strings(index?.pins)) {
        for (const ref of index.pins) {
          this.grace.set(ref, until);
        }
      }
      if (validIndex) {
        for (const e of index.entries) {
          if (e.protected) {
            this.grace.set(e.resource.reference, until);
          }
        }
      }
      if (pins === null || (pins !== undefined && !strings(pins))) {
        this.quietUntil = Math.max(this.quietUntil, until);
      }
      if (side !== undefined) {
        await this.backup(this.side, side);
        this.report(new Error('Invalid leases; deletion suspended'), 'lease-recovery');
      }
      await this.persist();
    }
    if (this.migrate && raw !== undefined) {
      await this.backup(this.file, raw);
      if (!validIndex) {
        this.report(new Error('Rebuilding damaged media index'), 'index-recovery');
      }
    }

    return { entries: validIndex ? index.entries : [], rebuild: !validIndex, migrate: this.migrate };
  }

  private async backup(file: string, raw: string) {
    // Keep the original in place until the atomic replacement succeeds.
    const backup = file + '.backup';
    const existing = await read(backup);

    if (existing === raw) {
      return;
    }
    const target = existing === undefined ? backup : backup + '-' + createHash('sha256').update(raw).digest('hex');

    if (existing === undefined || (await read(target)) !== raw) {
      await writeAtomicFile(target, raw);
    }
  }

  async persist() {
    const text = JSON.stringify({
      version: 1,
      namespace: this.namespace,
      leases: this.leases,
      capacity: this.capacity,
      quietUntil: this.quietUntil,
      grace: Object.fromEntries(this.grace),
      validity: Object.fromEntries(this.validity),
      sent: Object.fromEntries(this.sent),
      retired: Object.fromEntries(this.retired)
    });

    if (text !== this.previous) {
      await writeAtomicFile(this.side, text);
      this.previous = text;
    }
  }

  async migrated() {
    if (!this.migrate) {
      return;
    }
    this.migrate = false;
    try {
      await rename(this.file + '.pins', this.file + '.pins.migrated-' + randomUUID());
    } catch (error) {
      if (error.code !== 'ENOENT') {
        this.report(error, 'index-migration');
      }
    }
  }
}

import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { socialConversation, type SocialDestination } from './social';

type Account = { platform: string; botId: string };
type Contact = { id: string; name: string; note: string; manual?: boolean; server?: boolean; reach?: SocialContactReach };
type Snapshot = Account & { items: Contact[]; partial?: boolean; updatedAt: number };
export type SocialContactReach = {
  relation: 'active' | 'removed' | 'unknown';
  proactive: 'yes' | 'no' | 'unknown';
  source: 'event' | 'history' | 'sync' | 'manual' | 'import';
  firstSeen: number;
  lastInteraction?: number;
  interactions: number;
  permissionAt?: number;
  /** Derived for UI and batch selection, never persisted as the source of truth. */
  blockedReason?: string;
  lastPush?: { at: number; state: 'confirmed' | 'failed' | 'unconfirmed'; detail: string };
};
function validId(v: unknown): v is string {
  return typeof v === 'string' && !!v && v.trim() === v && v.length <= 256 && !v.includes('\0');
}

const hash = (...values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');

function key(a: Account, k: Kind) {
  if (!validId(a.platform) || !validId(a.botId) || !['friends', 'groups'].includes(k)) { throw Error('无效联系人目录'); }

  return hash(a.platform, a.botId, k, '');
}
type Kind = 'friends' | 'groups';
type Entry = SocialContactReach & { id: string; name: string; receipts?: string[]; relationAt?: number };
type Target = Pick<SocialDestination, 'scope' | 'id'>;
const kindOf = (t: Target) => (t.scope === 'user' ? 'friends' : t.scope === 'group' ? 'groups' : undefined);
const pk = (a: Account, k: Kind, id: string) => hash(key(a, k), id);

function initial(id: string, name: string, source: SocialContactReach['source'], at: number): Entry {
  return { id, name: name || id, source, firstSeen: at, relation: 'unknown', proactive: 'unknown', interactions: 0 };
}
function visible({ id: _id, name: _name, receipts: _receipts, relationAt: _at, ...info }: Entry): SocialContactReach {
  return { ...info, blockedReason: blocked(info) };
}
function blocked(info?: SocialContactReach) {
  return info?.relation === 'removed' ? '关系已解除' : info?.proactive === 'no' ? '目标禁止主动消息' : '';
}

let handle: DatabaseSync | undefined;

function db() {
  if (handle) { return handle; }
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
  const dir = resolve('data/alemonjs');

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const store = new DatabaseSync(resolve(dir, 'contacts.sqlite'));

  try {
    store.exec(`PRAGMA busy_timeout=500;
 PRAGMA journal_mode=WAL;
 PRAGMA synchronous=NORMAL;
 CREATE TABLE IF NOT EXISTS contacts(id TEXT PRIMARY KEY, platform TEXT NOT NULL, botId TEXT NOT NULL, directory TEXT NOT NULL, payload TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS contact_directory ON contacts(directory);`);
    handle = store;

    return store;
  } catch (error) {
    store.close();
    throw error;
  }
}
function close() {
  handle?.close();
  handle = undefined;
}
function write(fn: () => void) {
  const store = db();

  store.exec('BEGIN IMMEDIATE');
  try {
    fn();
    store.exec('COMMIT');
  } catch (error) {
    store.exec('ROLLBACK');
    throw error;
  }
}
function lookup(a: Account, k: Kind, id: string): Entry | undefined {
  const row = db().prepare('SELECT payload FROM contacts WHERE id=?').get(pk(a, k, id));

  return row ? JSON.parse(String(row.payload)) : undefined;
}
function put(a: Account, k: Kind, value: Entry) {
  db()
    .prepare('INSERT INTO contacts VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload')
    .run(pk(a, k, value.id), a.platform, a.botId, key(a, k), JSON.stringify(value));
}
function accounts(): Account[] {
  return db()
    .prepare('SELECT DISTINCT platform,botId FROM contacts')
    .all()
    .map(row => ({ platform: String(row.platform), botId: String(row.botId) }));
}
function reason(a: Account, t: Target) {
  const k = kindOf(t);

  return k ? blocked(lookup(a, k, t.id)) : '';
}
function recordDelivery(a: Account, t: Target, result: NonNullable<SocialContactReach['lastPush']>) {
  const k = kindOf(t);

  if (!k) { return; }
  write(() => {
    const row = lookup(a, k, t.id);

    if (row) { put(a, k, { ...row, lastPush: result }); }
  });
}
function recordRemoval(a: Account, t: Target, started: number) {
  const k = kindOf(t);

  if (!k || !validId(t.id) || !validId(a.platform) || !validId(a.botId) || serverList(a, k)) { return; }
  write(() => {
    const row = lookup(a, k, t.id) ?? initial(t.id, t.id, 'event', started);

    if ((row.relationAt || 0) > started) { return; }
    row.relation = 'removed';
    row.relationAt = Date.now();
    row.proactive = 'unknown';
    delete row.permissionAt;
    put(a, k, row);
  });
}
function recordPermission(a: Account, id: string, enabled: boolean, started: number) {
  if (a.platform !== 'qq-bot' || !validId(id)) { return; }
  write(() => {
    const row = lookup(a, 'groups', id) ?? initial(id, id, 'event', started);

    if ((row.permissionAt ?? 0) >= started || (row.relationAt ?? 0) > started || row.relation === 'removed') { return; }
    row.proactive = enabled ? 'yes' : 'no';
    row.permissionAt = Date.now();
    put(a, 'groups', row);
  });
}
function observeContact(e: Record<string, unknown>) {
  if (e.IsBot || !validId(e.Platform) || !validId(e.BotId)) { return; }
  const a = { platform: e.Platform, botId: e.BotId };
  const message = e.name === 'message.create' || e.name === 'private.message.create';
  const tag = String(e.tag || e._tag || '');
  let k: Kind | undefined, id: unknown, relation: SocialContactReach['relation'] | undefined, permission: boolean | undefined;

  if (message) {
    const to = socialConversation(e);

    if (!to || to.topic) { return; }
    k = kindOf(to);
    id = to.id;
  } else if (a.platform === 'qq-bot') {
    const notice = e.Notice as { type?: string; enabled?: boolean } | undefined;
    const target = e.Target as { scope?: string; targetId?: string; BotId?: string } | undefined;

    if (target?.BotId && target.BotId !== a.botId) { return; }
    if (['FRIEND_ADD', 'FRIEND_DEL', 'C2C_MSG_RECEIVE', 'C2C_MSG_REJECT'].includes(tag)) {
      k = 'friends';
      id = target?.targetId || e.UserId;
      if (target && target.scope !== 'c2c') { return; }
    } else if (
      ['GROUP_ADD_ROBOT', 'GROUP_DEL_ROBOT', 'GROUP_MSG_RECEIVE', 'GROUP_MSG_REJECT', 'GROUP_BOT_PROACTIVE_MSG_CHANGE'].includes(tag)
      || notice?.type === 'proactive-messages'
    ) {
      k = 'groups';
      id = target?.targetId || e.GuildId || e.ChannelId;
      if ((target && target.scope !== 'group') || (e.SpaceId && e.SpaceId !== 'GROUP:' + id)) { return; }
    } else { return; }
    if (tag === 'FRIEND_ADD' || tag === 'GROUP_ADD_ROBOT') { relation = 'active'; } else if (tag === 'FRIEND_DEL' || tag === 'GROUP_DEL_ROBOT') { relation = 'removed'; } else if (tag.endsWith('_MSG_RECEIVE')) { permission = true; } else if (tag.endsWith('_MSG_REJECT')) { permission = false; } else {
      const value = notice?.enabled ?? (e.value as { allow_proactive_msg?: boolean } | undefined)?.allow_proactive_msg;

      if (typeof value !== 'boolean') { return; }
      permission = value;
    }
  }
  if (!k || !validId(id)) { return; }
  const kind = k,
    targetId = id,
    now = Date.now();
  const name = String(kind === 'groups' ? e.GuildName || e.ChannelName || '' : e.UserName || '').slice(0, 160);
  const receipt = e.MessageId ? hash(e.name, tag, e.UserId, e.MessageId) : '';

  write(() => {
    const r = lookup(a, kind, targetId) ?? initial(targetId, name, 'event', now);

    if (receipt && r.receipts?.includes(receipt)) { return; }
    if (receipt) { r.receipts = [...(r.receipts || []).slice(-31), receipt]; }
    if (name && name !== targetId) { r.name = name; }
    if (message) {
      if (r.source !== 'sync') { r.source = 'event'; }
      r.lastInteraction = now;
      r.interactions++;
    }
    if (relation) {
      r.source = 'event';
      if (relation === 'removed' || r.relation === 'removed') {
        r.proactive = 'unknown';
        delete r.permissionAt;
      }
      r.relation = relation;
      r.relationAt = now;
    }
    if (permission !== undefined && r.relation !== 'removed') {
      r.proactive = permission ? 'yes' : 'no';
      r.permissionAt = now;
    }
    put(a, kind, r);
  });
}
function observedContact(a: Account, kind: Kind, id: string): Contact | undefined {
  const row = lookup(a, kind, id);

  if (row && !['manual', 'import'].includes(row.source)) { return { id, name: row.name, note: '' }; }
}

function get(a: Account, t: Target) {
  const k = kindOf(t);
  const entry = k && lookup(a, k, t.id);

  return entry ? { id: entry.id, name: entry.name, reach: visible(entry) } : undefined;
}
function directoryEntries(a: Account, k: Kind) {
  const rows = db().prepare('SELECT payload FROM contacts WHERE directory=? ORDER BY rowid').all(key(a, k));
  const entries = new Map<string, Entry>();

  for (const row of rows) {
    const r: Entry = JSON.parse(String(row.payload));

    entries.set(r.id, r);
  }

  return entries;
}
function list(a: Account, k: Kind) {
  return Array.from(directoryEntries(a, k).values(), r => ({ id: r.id, name: r.name, reach: visible(r) }));
}
function enrich<T extends Snapshot>(snapshot: T, k: Kind, panel = false): T {
  const entries = directoryEntries(snapshot, k);
  const items: Contact[] = snapshot.items.map(item => {
    const r = entries.get(item.id);

    if (k === 'groups' && snapshot.platform === 'qq-bot' && (!item.manual || item.server)) { return { ...item, server: true }; }
    entries.delete(item.id);
    if (!r) { return item; }

    return { ...item, reach: visible(r) };
  });

  for (const r of entries.values()) {
    if (r.source === 'manual' || r.source === 'import') { continue; }
    if (!panel && (r.source === 'history' || (r.source === 'sync' && r.relation === 'unknown'))) { continue; }
    items.push({ id: r.id, name: r.name, note: '', reach: visible(r) });
  }
  const updatedAt = panel
    ? items.reduce(
        (at, { reach: r }) => Math.max(at, r?.firstSeen || 0, r?.lastInteraction || 0, r?.permissionAt || 0, r?.lastPush?.at || 0),
        snapshot.updatedAt
      )
    : snapshot.updatedAt;

  return { ...snapshot, updatedAt, items, partial: snapshot.partial || items.length > snapshot.items.length };
}

function serverList(a: Account, k: Kind) {
  return k === 'groups' && ['discord', 'kook', 'heybox', 'qq-bot'].includes(a.platform);
}

function recordSnapshot(
  a: Account,
  k: Kind,
  items: Contact[],
  at: number,
  { complete = false, manual = false, seedOnly = false }: { complete?: boolean; manual?: boolean; seedOnly?: boolean } = {}
) {
  if (!manual && serverList(a, k)) { return; }
  write(() => {
    const existing = directoryEntries(a, k);
    const changed: Entry[] = [];

    for (const item of items) {
      if (!validId(item.id) || item.server) { continue; }
      const prev = existing.get(item.id);

      existing.delete(item.id);
      if (prev && (manual || seedOnly)) { continue; }
      const r = prev ?? initial(item.id, item.name, manual ? ((item as { origin?: string }).origin === 'import' ? 'import' : 'manual') : 'sync', at);

      if (!manual) {
        if (prev && (prev.relationAt || 0) > at) { continue; }
        if (prev && r.relation === 'active' && r.name === item.name && r.source === 'sync') { continue; }
        if (r.relation === 'removed' && a.platform === 'qq-bot') { continue; }
        r.name = item.name;
        r.source = 'sync';
        r.relation = 'active';
        r.relationAt = at;
      }
      changed.push(r);
    }
    if (complete) {
      for (const r of existing.values()) {
        if ((r.relationAt || 0) > at || r.source !== 'sync' || r.relation === 'removed') { continue; }
        if (r.relation === 'unknown') { continue; }
        r.relation = 'unknown';
        r.relationAt = at;
        changed.push(r);
      }
    }

    for (const row of changed) { put(a, k, row); }
  });
}
function restore(a: Account, k: Kind, old: Entry) {
  if (!validId(old.id)) { return; }
  write(() => {
    const current = lookup(a, k, old.id);

    if (!current) {
      put(a, k, old);

      return;
    }
    if (old.firstSeen && (!current.firstSeen || old.firstSeen < current.firstSeen)) { current.firstSeen = old.firstSeen; }
    if (!current.lastInteraction && old.lastInteraction) {
      current.lastInteraction = old.lastInteraction;
      current.interactions = old.interactions;
    }
    if ((old.relationAt || 0) > (current.relationAt || 0)) {
      current.relation = old.relation;
      current.relationAt = old.relationAt;
    }
    if ((old.permissionAt || 0) > (current.permissionAt || 0) && (old.permissionAt || 0) >= (current.relationAt || 0)) {
      current.proactive = old.proactive;
      current.permissionAt = old.permissionAt;
    }
    if ((old.lastPush?.at || 0) > (current.lastPush?.at || 0)) { current.lastPush = old.lastPush; }
    put(a, k, current);
  });
}
function history(a: Account, t: Target, name: string, at: number, count = 0) {
  const k = kindOf(t);

  if (!k || !validId(t.id)) { return; }
  const row = initial(t.id, name, 'history', at);

  if (count) {
    row.lastInteraction = at;
    row.interactions = count;
  }
  restore(a, k, row);
}
function summarize(items: Contact[]) {
  const stats = { total: 0, active: 0, removed: 0, yes: 0, no: 0, unknown: 0 };

  for (const { reach, server } of items) {
    if (server) { continue; }
    stats.total++;
    if (reach?.relation === 'active') { stats.active++; }
    if (reach?.relation === 'removed') { stats.removed++; } else { stats[reach?.proactive ?? 'unknown']++; }
  }

  return stats;
}
/** Account-scoped contact state shared by all plugins in this host. */
export const socialContacts = {
  accounts,
  get,
  list,
  observe: observeContact,
  reason,
  blocked,
  recordDelivery,
  recordPermission,
  recordRemoval,
  recordSnapshot,
  observedContact,
  enrich,
  summarize,
  restore,
  history,
  close
};

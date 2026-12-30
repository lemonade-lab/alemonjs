import { serialQueue, updatesFor, releaseUpdates } from './queue.js';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { driverPath, loadDriver } from '../sql/driver.js';
import { registry, settleClosures } from '../registry.js';
import { KVStoreError, type Backend, type Entry, type Kind } from './backend.js';

type Row = Entry & { expires: number | null };
type Params = (number | string | null)[];
type Done = (error: Error | null) => void;
type Connection = {
  run(sql: string, args: Params, done: Done): void;
  get(sql: string, args: Params, done: (error: Error | null, row?: Row) => void): void;
  close(done: Done): void;
};
const table = 'alemonjs_kv_v1';
function run(db: Connection, sql: string, args: Params = []) {
  return new Promise<void>((ok, fail) => db.run(sql, args, e => (e ? fail(e) : ok())));
}
function read(db: Connection, key: string) {
  return new Promise<Row | undefined>((ok, fail) =>
    db.get('SELECT data,version,expires FROM ' + table + ' WHERE k=?', [key], (e, row) => (e ? fail(e) : ok(row)))
  );
}
function close(db: Connection) {
  return new Promise<void>((ok, fail) => db.close(e => (e ? fail(e) : ok())));
}
async function open(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const { Database } = loadDriver('sqlite3') as { Database: new (path: string, done: Done) => Connection };
  const db = await new Promise<Connection>((ok, fail) => {
    const connection = new Database(path, e => (e ? fail(e) : ok(connection)));
  });
  try {
    await run(db, 'PRAGMA busy_timeout=5000');
    await run(db, 'CREATE TABLE IF NOT EXISTS ' + table + ' (k TEXT PRIMARY KEY,data TEXT NOT NULL,version TEXT NOT NULL,expires INTEGER)');
    await run(db, 'CREATE INDEX IF NOT EXISTS alemonjs_kv_expiry_v1 ON ' + table + '(expires)');
    return db;
  } catch (error) {
    await close(db);
    throw error;
  }
}

// Serialize connections to the same file so busy waits cannot exhaust libuv workers.
const schedule = serialQueue();
function pool(path: string) {
  let db: Connection | undefined;

  function enqueue<T>(action: () => Promise<T>) {
    return schedule(path, action).catch(error => {
      if (error instanceof KVStoreError) throw error;
      throw new KVStoreError('STORAGE_ERROR');
    });
  }
  function execute<T>(key: string, write: boolean, action: (db: Connection, row: Row | undefined, now: number) => Promise<T>) {
    return enqueue(async () => {
      const conn = (db ??= await open(path));
      if (write) await run(conn, 'BEGIN IMMEDIATE');
      try {
        const row = await read(conn, key);
        const now = Date.now();
        const result = await action(conn, row && (row.expires === null || row.expires > now) ? row : undefined, now);
        if (write) {
          await run(conn, 'DELETE FROM ' + table + ' WHERE rowid IN (SELECT rowid FROM ' + table + ' WHERE expires<=? LIMIT 64)', [now]);
          await run(conn, 'COMMIT');
        }
        return result;
      } catch (error) {
        if (write)
          try {
            await run(conn, 'ROLLBACK');
          } catch {
            db = undefined;
            await close(conn);
          }
        throw error;
      }
    });
  }
  return {
    path,
    execute,
    close: () =>
      enqueue(async () => {
        if (db) await close(db);
      })
  };
}
type Pool = ReturnType<typeof pool>;
function connections() {
  let main: Pool | null = null;
  return registry<Pool>(
    () => main,
    c => {
      main = c;
    },
    p => {
      releaseUpdates(p);
      return p.close();
    }
  );
}
const stores = { kv: connections(), cache: connections() };
export function closeSQLiteStores(name?: string) {
  return settleClosures(Object.values(stores).map(s => s.close(name)));
}
export function closeAllSQLiteStores() {
  return settleClosures(Object.values(stores).map(s => s.closeAll()));
}

export function sqliteBackend(kind: Kind, storage: string, id?: string): Backend {
  if (!driverPath('sqlite3')) throw new Error('SQLite 存储需要安装 sqlite3 驱动');
  const path = storage === ':memory:' ? storage : resolve(storage);
  const clients = stores[kind];
  const client = clients.get(id, () => pool(path));
  if (client.path !== path) throw new Error('SQLite 路径已变更，请先关闭实例');
  const execute: Pool['execute'] = (key, write, action) => {
    if (clients.peek(id) !== client) return Promise.reject(new KVStoreError('CLOSED'));
    return client.execute(key, write, action);
  };
  return {
    schedule: updatesFor(client),
    read: key => execute(key, false, async (_, row) => row ?? null),
    ttl: key => execute(key, false, async (_, row, now) => (!row ? -2 : row.expires === null ? -1 : Math.ceil((row.expires - now) / 1000))),
    remove: key =>
      execute(key, true, async (db, row) => {
        if (!row) return false;
        await run(db, 'DELETE FROM ' + table + ' WHERE k=?', [key]);
        return true;
      }),
    expire: (key, seconds, version) =>
      execute(key, true, async (db, row, now) => {
        if (!row) return false;
        await run(db, 'UPDATE ' + table + ' SET expires=?,version=? WHERE k=?', [now + seconds * 1000, version, key]);
        return true;
      }),
    mutate: (key, m) =>
      execute(key, true, async (db, row, now) => {
        if ((m.condition === 'nx' && row) || (m.condition === 'xx' && !row) || (m.condition === 'match' && row?.version !== m.expected)) return false;
        let data = m.data;
        if (m.op === 'increment') {
          const value = row?.data ?? '0';
          const sum = Number(value) + Number(data);
          if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || !Number.isSafeInteger(sum)) throw new KVStoreError('INVALID_COUNTER');
          data = String(sum);
        }
        const expires = m.keepTTL && row ? row.expires : m.ttl ? now + m.ttl * 1000 : null;
        await run(db, 'INSERT OR REPLACE INTO ' + table + ' (k,data,version,expires) VALUES (?,?,?,?)', [key, data, m.version, expires]);
        return m.op === 'increment' ? Number(data) : true;
      })
  };
}

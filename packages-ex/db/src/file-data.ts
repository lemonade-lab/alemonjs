import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { checkOptions, type WriteOptions } from './file-io.js';

type Data = string | Uint8Array;
type JsonOptions = Pick<WriteOptions, 'mode' | 'signal' | 'ifMatch' | 'ifNoneMatch'> & { space?: number };
type UpdateOptions = Pick<WriteOptions, 'mode' | 'signal'>;
type JsonUpdateOptions<T> = UpdateOptions & { defaultValue?: T; space?: number };
type Snapshot<T> = { data: T; etag: string };

export function version(data: Buffer) {
  return '"' + createHash('sha256').update(data).digest('hex') + '"';
}

function decode<T>(data: Buffer): T {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    // A parser error can contain a fragment of private plugin data.
    throw Object.assign(new SyntaxError('文件不是有效的 UTF-8 JSON'), { code: 'INVALID_JSON' });
  }
}

function encode(value: unknown, space = 2) {
  if (!Number.isInteger(space) || space < 0 || space > 10) throw new RangeError('space 必须为 0 到 10 的整数');
  const text = JSON.stringify(value, null, space);
  if (text === undefined) throw new TypeError('无法将该值写为 JSON');
  return text;
}

// Only updates share this queue. Ordinary writes are detected at commit time.
const pending = new Map<string, Promise<void>>();
const changing = new AsyncLocalStorage<boolean>();
function enqueue<T>(key: string, work: () => Promise<T>) {
  if (changing.getStore()) throw new Error('更新回调内不能嵌套调用 update 或 updateJSON');
  const result = (pending.get(key) ?? Promise.resolve()).then(work);
  const release = () => {
    if (pending.get(key) === tail) pending.delete(key);
  };
  const tail = result.then(release, release);
  pending.set(key, tail);
  return result;
}

export function dataMethods(
  keyFor: (path: string) => string,
  read: (path: string) => Promise<Buffer>,
  write: (path: string, data: Data, options: WriteOptions) => Promise<void>
) {
  async function readWithETag(path: string): Promise<Snapshot<Buffer>> {
    const data = await read(path);
    return { data, etag: version(data) };
  }
  async function readJSONWithETag<T = unknown>(path: string): Promise<Snapshot<T>> {
    const { data, etag } = await readWithETag(path);
    return { data: decode<T>(data), etag };
  }
  async function readJSON<T = unknown>(path: string, options: { defaultValue?: T } = {}): Promise<T> {
    checkOptions(options, ['defaultValue']);
    const fallback = Object.hasOwn(options, 'defaultValue');
    const value = options.defaultValue;
    try {
      return decode<T>(await read(path));
    } catch (error) {
      if (fallback && (error as NodeJS.ErrnoException).code === 'ENOENT') return value;
      throw error;
    }
  }
  async function writeJSON(path: string, value: unknown, options: JsonOptions = {}) {
    checkOptions(options, ['mode', 'signal', 'space', 'ifMatch', 'ifNoneMatch']);
    const { space, ...settings } = options;
    await write(path, encode(value, space), settings);
  }

  async function modify<T>(path: string, options: UpdateOptions, change: (data: Buffer | null) => Promise<{ data: Data; result: T }>): Promise<T> {
    const { signal, mode } = options;
    return enqueue(keyFor(path), async () => {
      signal?.throwIfAborted();
      let current: Snapshot<Buffer> | null = null;
      try {
        current = await readWithETag(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      signal?.throwIfAborted();
      const { data, result } = await changing.run(true, () => change(current?.data ?? null));
      signal?.throwIfAborted();
      await write(path, data, current ? { mode, signal, ifMatch: current.etag } : { mode, signal, ifNoneMatch: '*' });
      return result;
    });
  }

  async function update(path: string, change: (data: Buffer | null) => Data | Promise<Data>, options: UpdateOptions = {}): Promise<Buffer> {
    checkOptions(options, ['mode', 'signal']);
    return modify(path, options, async current => {
      const next = await change(current);
      if (typeof next !== 'string' && !(next instanceof Uint8Array)) throw new TypeError('update 必须返回字符串或 Uint8Array');
      const data = typeof next === 'string' ? Buffer.from(next, 'utf8') : Buffer.from(next);
      return { data, result: data };
    });
  }

  async function updateJSON<T>(path: string, change: (data: T | null) => T | Promise<T>, options: JsonUpdateOptions<T> = {}): Promise<T> {
    checkOptions(options, ['defaultValue', 'space', 'mode', 'signal']);
    const { space, defaultValue: fallback } = options;
    return modify(path, options, async current => {
      const before = current === null ? (fallback === undefined ? null : structuredClone(fallback)) : decode<T>(current);
      const result = await change(before);
      return { data: encode(result, space), result };
    });
  }

  return { readJSON, writeJSON, readWithETag, readJSONWithETag, update, updateJSON };
}

import type { Dir, ReadStream, Stats, WriteStream } from 'node:fs';
import { sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { checkOptions, type WriteStreamOptions } from './file-io.js';

export type FileEntry = {
  name: string;
  path: string;
  isDirectory(): boolean;
  isFile(): boolean;
};
type CopyOptions = { exclusive?: boolean; signal?: AbortSignal };
type WalkOptions = { maxDepth?: number; signal?: AbortSignal };
type ListOptions = { withFileTypes?: boolean };
type IO = {
  stat: (path: string) => Promise<Stats>;
  mkdir: (path: string, options?: { exclusive?: boolean }) => Promise<void>;
  createReadStream: (path: string) => ReadStream;
  createWriteStream: (path: string, options: WriteStreamOptions) => WriteStream;
};
type DirectoryAccess = {
  list: (path?: string) => Promise<string[]>;
  open: (path?: string) => Promise<{ dir: Dir; inspectEntry: (name: string) => Promise<Stats | undefined> }>;
};

export function treeMethods(store: IO, keyFor: (path: string) => string, dirs: DirectoryAccess) {
  async function* opendir(path?: string, options: { signal?: AbortSignal } = {}): AsyncGenerator<FileEntry> {
    checkOptions(options, ['signal']);
    const { signal } = options;
    signal?.throwIfAborted();
    const { dir, inspectEntry } = await dirs.open(path);
    // Node closes the directory descriptor on exhaustion, throw and early return.
    for await (const entry of dir) {
      signal?.throwIfAborted();

      const child = path === undefined ? entry.name : path + '/' + entry.name;
      keyFor(child);
      const info = await inspectEntry(entry.name);
      signal?.throwIfAborted();
      if (!info) continue;
      const directory = info.isDirectory();
      yield { name: entry.name, path: child, isDirectory: () => directory, isFile: () => !directory };
    }
  }

  function readdir(path?: string, options?: { withFileTypes?: false }): Promise<string[]>;
  function readdir(path: string | undefined, options: { withFileTypes: true }): Promise<FileEntry[]>;
  function readdir(options: { withFileTypes: true }): Promise<FileEntry[]>;
  function readdir(options: { withFileTypes?: false }): Promise<string[]>;
  async function readdir(input?: string | ListOptions, options: ListOptions = {}): Promise<FileEntry[] | string[]> {
    if (input !== undefined && typeof input !== 'string' && typeof input !== 'object') throw new TypeError('无效的存储路径');
    const path = typeof input === 'string' ? input : undefined;
    const settings = typeof input === 'object' ? input : options;
    checkOptions(settings, ['withFileTypes']);
    const { withFileTypes = false } = settings;
    if (typeof withFileTypes !== 'boolean') throw new TypeError('withFileTypes 必须为布尔值');
    if (!withFileTypes) return dirs.list(path);
    const entries: FileEntry[] = [];
    for await (const entry of opendir(path)) entries.push(entry);
    return entries;
  }

  async function* walk(path?: string, options: WalkOptions = {}): AsyncGenerator<FileEntry> {
    checkOptions(options, ['maxDepth', 'signal']);
    const { maxDepth = Infinity, signal } = options;
    if (maxDepth !== Infinity && (!Number.isSafeInteger(maxDepth) || maxDepth < 0)) throw new RangeError('无效的 maxDepth');
    if (path !== undefined) keyFor(path);
    signal?.throwIfAborted();
    const stack = [{ path, depth: 0 }];
    while (stack.length) {
      const next = stack.pop();
      if (next.depth >= maxDepth) continue;
      for await (const entry of opendir(next.path, { signal })) {
        if (entry.isDirectory()) stack.push({ path: entry.path, depth: next.depth + 1 });
        yield entry;
      }
    }
  }

  function validateCopy(from: string, to: string, exclusive: boolean) {
    const source = keyFor(from);
    const dest = keyFor(to);
    if (source === dest || source.startsWith(dest + sep) || dest.startsWith(source + sep)) throw new Error('复制的源路径和目标路径不能相同或相互包含');
    if (typeof exclusive !== 'boolean') throw new TypeError('exclusive 必须为布尔值');
  }

  async function copyFile(from: string, to: string, options: CopyOptions = {}) {
    checkOptions(options, ['exclusive', 'signal']);
    const { exclusive = false, signal } = options;
    validateCopy(from, to, exclusive);
    signal?.throwIfAborted();
    if (!(await store.stat(from)).isFile()) throw Object.assign(new Error('复制源必须是文件'), { code: 'EISDIR' });
    await pipeline(store.createReadStream(from), store.createWriteStream(to, { atomic: true, flags: exclusive ? 'wx' : 'w' }), { signal });
  }

  async function cp(from: string, to: string, options: CopyOptions & { recursive?: boolean } = {}) {
    checkOptions(options, ['recursive', 'exclusive', 'signal']);
    const { recursive = false, exclusive = false, signal } = options;
    validateCopy(from, to, exclusive);
    if (typeof recursive !== 'boolean') throw new TypeError('recursive 必须为布尔值');
    signal?.throwIfAborted();
    if ((await store.stat(from)).isFile()) return copyFile(from, to, { exclusive, signal });
    if (!recursive) throw Object.assign(new Error('复制目录需要 recursive: true'), { code: 'EISDIR' });
    await store.mkdir(to, { exclusive });
    for await (const entry of walk(from, { signal })) {
      const dest = to + entry.path.slice(from.length);
      if (entry.isDirectory()) await store.mkdir(dest, { exclusive });
      else await copyFile(entry.path, dest, { exclusive, signal });
    }
  }
  return { readdir, opendir, walk, copyFile, cp };
}

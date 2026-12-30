import * as fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { opendir, lstat, mkdir, open, link, readdir, rename, unlink, rm, rmdir } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { dataMethods } from './file-data.js';
import { treeMethods } from './file-tree.js';
import * as framework from 'alemonjs';
import { getDbConfig, storeBinding, type StoreOptions } from './config.js';
import {
  checkOptions,
  readStream,
  writeStream,
  writePlan,
  type ReadStreamOptions,
  type WriteOptions,
  type WriteStreamOptions,
  type WriteSession
} from './file-io.js';

const { O_NOFOLLOW = 0, O_RDONLY, O_WRONLY, O_TRUNC, O_CREAT, O_EXCL } = fs.constants;
type DirectoryOptions = { recursive?: boolean; exclusive?: boolean; mode?: number };

// Serialize path resolution and namespace changes across handles, never the
// lifetime of a stream (a pipeline can read and write under the same root).
const queues = new Map<string, Promise<void>>();
const staging = new Set<string>();
const inPlace = new Map<string, number>();
function identityKey(info: fs.Stats) {
  return info.dev + ':' + info.ino;
}
function normalized(path: string) {
  return path.normalize('NFC').toLowerCase();
}
function staged(path: string) {
  return staging.size > 0 && [...staging].some(item => normalized(item) === normalized(path));
}
function busy(info: fs.Stats | undefined) {
  return info && inPlace.has(identityKey(info));
}
function serialized<T>(root: string, operation: () => Promise<T>): Promise<T> {
  const key = root.normalize('NFC').toLowerCase();
  const result = (queues.get(key) ?? Promise.resolve()).then(operation);
  const release = () => {
    if (queues.get(key) === tail) queues.delete(key);
  };
  const tail = result.then(release, release);
  queues.set(key, tail);
  return result;
}

const messages = {
  VERSION_CONFLICT: '文件版本已变化',
  EEXIST: '目标已存在',
  EISDIR: '不能向目录写入文件',
  ESTALE: '存储路径已变化',
  EBUSY: '目录中有未完成的写入',
  ECANCELED: '写入已取消'
};

function failure(code: keyof typeof messages) {
  return Object.assign(new Error(code + ': ' + messages[code]), { code });
}

function same(a: fs.Stats | undefined, b: fs.Stats | undefined) {
  return !!a && !!b && a.dev === b.dev && a.ino === b.ino;
}

function guardDirectory(path: string) {
  const prefix = (path + sep).normalize('NFC').toLowerCase();
  for (const item of staging) if (item.normalize('NFC').toLowerCase().startsWith(prefix)) throw failure('EBUSY');
}

function segment(name: string) {
  if (
    !name ||
    /[\uD800-\uDFFF]/u.test(name) ||
    Array.from(name).some(char => char.charCodeAt(0) < 32) ||
    /[\\/:*?"<>|]/.test(name) ||
    /[. ]$/.test(name) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)
  ) {
    throw new Error('无效的存储路径');
  }
  return name;
}

export function pluginNamespace(name: string | undefined, factory: string) {
  const plugin = name === undefined ? framework.getCurrentAppName?.() : name;
  if (plugin === undefined) throw new Error(`无法获取当前插件名称，请在插件上下文中调用 ${factory}() 或显式传入插件名称`);
  if (typeof plugin !== 'string' || !/^(@[\w.-]+\/)?[\w.-]+$/.test(plugin)) throw new Error('无效的插件名称');
  return plugin.split('/').map(segment);
}

async function inspect(path: string) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink > 1))) {
      throw new Error('存储路径不允许链接或特殊文件');
    }
    return info;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

/** Bind the store once to the current application, or pass a name outside plugin context. */
export function createFileStore(input?: string | StoreOptions) {
  const { name, instance } = storeBinding(input);
  const namespace = pluginNamespace(name, 'createFileStore');
  const dir = instance ? instance.config.filesDir : getDbConfig().filesDir || 'data/files';
  if (typeof dir !== 'string' || !dir.trim()) throw new Error('请配置实例的 filesDir');
  const root = resolve(dir);
  // Encoded names also isolate case variants on case-insensitive filesystems.
  if (instance) namespace.unshift('~instances', Buffer.from(instance.key).toString('hex'));

  const run = <T>(operation: () => Promise<T>) => serialized(root, operation);

  function keyFor(path: string) {
    if (typeof path !== 'string') throw new TypeError('无效的存储路径');
    return normalized(join(root, ...namespace, ...path.split('/').map(segment)));
  }

  async function locate(path: string, parents: boolean | 'namespace' = false, listRoot = false) {
    if (typeof path !== 'string') throw new TypeError('无效的存储路径');
    const parts = [...namespace, ...(listRoot ? [] : path.split('/').map(segment))];
    let target = root;
    if (parents) await mkdir(root, { recursive: true, mode: 0o700 });
    let info = await inspect(root);
    const ancestors: [string, fs.Stats][] = [];
    const verify = async () => {
      for (const [dir, expected] of ancestors) {
        if (!same(expected, await inspect(dir))) throw failure('ESTALE');
      }
    };
    for (const [index, part] of parts.entries()) {
      if (info) ancestors.push([target, info]);
      const parent = target;
      target = join(parent, part);
      if (staged(target)) throw failure('EBUSY');
      info = await inspect(target);
      const createParent = parents === 'namespace' ? index < namespace.length : parents && (listRoot || index < parts.length - 1);
      if (createParent && !info) {
        await verify();
        try {
          await mkdir(target, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        }
        info = await inspect(target);
      }
      // Reject a case-insensitive alias without moving legacy plugin data.
      if (index < namespace.length && info && !(await readdir(parent)).includes(part)) throw new Error('插件目录名称大小写冲突');
    }
    await verify();
    return { target, info, verify };
  }

  async function checkedOpen(target: string, expected: fs.Stats | undefined, bits: number, verify: () => Promise<void>, mode = 0o600) {
    const handle = await open(target, (bits & ~O_TRUNC) | O_NOFOLLOW, mode);
    try {
      const actual = await handle.stat();
      await verify();
      if ((expected && !same(expected, actual)) || !same(actual, await inspect(target))) throw failure('ESTALE');
      if (bits & O_TRUNC) await handle.truncate(0);
      return handle;
    } catch (error) {
      await handle.close();
      throw error;
    }
  }

  function reader(path: string) {
    return run(async () => {
      const { target, info, verify } = await locate(path);
      return checkedOpen(target, info, O_RDONLY, verify);
    });
  }

  // Called inside the same root queue as publication. Never enqueue a nested read.
  async function verifyVersion(current: Awaited<ReturnType<typeof locate>>, expected: string) {
    const { target, info, verify } = current;
    if (!info || !info.isFile() || busy(info)) throw failure('VERSION_CONFLICT');
    const handle = await checkedOpen(target, info, O_RDONLY, verify);
    try {
      const digest = createHash('sha256');
      for await (const part of handle.createReadStream({ autoClose: false })) digest.update(part);
      if ('"' + digest.digest('hex') + '"' !== expected || !same(info, await inspect(target))) throw failure('VERSION_CONFLICT');
    } finally {
      await handle.close();
    }
  }

  function begin(path: string, plan: ReturnType<typeof writePlan>, checkCommit: () => void, signal?: AbortSignal): Promise<WriteSession> {
    return run(async () => {
      const { atomic, exclusive, bits, mode, cleanupOnError, ifMatch, ifNoneMatch } = plan;
      const { target, info, verify } = await locate(path, !ifMatch);
      if (ifMatch && (!info || !info.isFile() || busy(info))) throw failure('VERSION_CONFLICT');
      const conflict = () => failure(ifNoneMatch ? 'VERSION_CONFLICT' : 'EEXIST');
      if (exclusive && info) throw conflict();
      if (info?.isDirectory()) throw failure('EISDIR');

      const file = atomic ? join(dirname(target), '.alemonjs-' + randomUUID() + '.tmp') : target;
      if (atomic && info) {
        // Preserve the original write access check before replacing an existing file.
        await (await checkedOpen(target, info, O_WRONLY, verify)).close();
      }
      await verify();
      signal?.throwIfAborted();
      const handle = atomic
        ? await checkedOpen(file, undefined, O_CREAT | O_EXCL | O_WRONLY, verify, info ? info.mode & 0o777 : mode)
        : await checkedOpen(file, info, bits, verify, mode);
      let active: string;
      if (atomic) staging.add(file);
      else {
        try {
          active = identityKey(await handle.stat());
        } catch (error) {
          await handle.close();
          throw error;
        }
        inPlace.set(active, (inPlace.get(active) ?? 0) + 1);
      }
      async function commit(success: boolean) {
        if (!atomic && !(exclusive && cleanupOnError && !success)) return handle.close();
        await run(async () => {
          let identity: fs.Stats | undefined;
          let remove = atomic;
          try {
            identity = await handle.stat();
            await verify();
            if (!same(identity, await inspect(file))) {
              if (success) throw failure('ESTALE');
              return;
            }
            if (!atomic) {
              // Keep the original descriptor open until the identity check and unlink.
              await unlink(file);
              return;
            }
            if (!success) return;
            const current = await locate(path);
            if (exclusive && current.info) throw conflict();
            if (ifMatch) await verifyVersion(current, ifMatch);
            await handle.close();
            await verify();
            checkCommit();
            if (exclusive) {
              // A rename would silently overwrite a concurrent winner.
              try {
                await link(file, target);
              } catch (error) {
                if (ifNoneMatch && (error as NodeJS.ErrnoException).code === 'EEXIST') throw conflict();
                throw error;
              }
            } else {
              await rename(file, target);
              remove = false;
            }
          } finally {
            try {
              if (remove && identity) {
                await verify();
                // A published exclusive file has two links until this step.
                const remaining = await lstat(file).catch(error => {
                  if (error.code !== 'ENOENT') throw error;
                  return undefined;
                });
                if (same(identity, remaining)) await unlink(file);
              }
            } finally {
              staging.delete(file);
              await handle.close();
            }
          }
        });
      }
      async function finish(success: boolean) {
        try {
          await commit(success);
        } finally {
          if (active) {
            const n = inPlace.get(active) - 1;
            if (n) inPlace.set(active, n);
            else inPlace.delete(active);
          }
        }
      }
      return { handle, finish };
    });
  }

  async function read(path: string): Promise<Buffer>;
  async function read(path: string, encoding: BufferEncoding): Promise<string>;
  async function read(path: string, encoding?: BufferEncoding): Promise<string | Buffer> {
    const file = await reader(path);
    try {
      return encoding ? await file.readFile(encoding) : await file.readFile();
    } finally {
      await file.close();
    }
  }

  async function write(path: string, data: string | Uint8Array, options: WriteOptions | BufferEncoding = {}) {
    const input = typeof options === 'string' ? { encoding: options } : options;
    const plan = writePlan(input);
    const signal = input.signal;
    signal?.throwIfAborted();
    const session = await begin(path, plan, () => signal?.throwIfAborted(), signal);
    try {
      await session.handle.writeFile(data, { encoding: plan.encoding, signal });
      signal?.throwIfAborted();
    } catch (error) {
      await session.finish(false);
      throw error;
    }
    await session.finish(true);
  }

  const store = {
    readFile: read,
    writeFile: write,
    createReadStream(path: string, options: ReadStreamOptions = {}) {
      return readStream(path, options, () => reader(path));
    },
    createWriteStream(path: string, options: WriteStreamOptions = {}): fs.WriteStream {
      const plan = writePlan(options, true);
      const stream = writeStream(path, plan, () =>
        begin(path, plan, () => {
          if (stream.destroyed) throw failure('ECANCELED');
        })
      );
      return stream;
    },
    async appendFile(path: string, data: string | Uint8Array) {
      await write(path, data, { flag: 'a' });
    },
    async mkdir(path: string, options: DirectoryOptions = {}) {
      checkOptions(options, ['recursive', 'exclusive', 'mode']);
      const { recursive = true, exclusive = false, mode = 0o700 } = options;
      if (typeof recursive !== 'boolean' || typeof exclusive !== 'boolean') throw new TypeError('无效的目录创建选项');
      await run(async () => {
        const { target, info } = await locate(path, recursive ? true : 'namespace');
        if (recursive && !exclusive && info?.isDirectory()) return;
        await mkdir(target, { mode });
      });
    },
    async rmdir(path: string, options: { recursive?: boolean } = {}) {
      checkOptions(options, ['recursive']);
      const { recursive = false } = options;
      if (typeof recursive !== 'boolean') throw new TypeError('无效的目录删除选项');
      await run(async () => {
        const { target, info } = await locate(path);
        guardDirectory(target);
        if (recursive && info?.isDirectory()) return rm(target, { recursive: true });
        await rmdir(target);
      });
    },
    async rm(path: string, options: fs.RmOptions = {}) {
      checkOptions(options, ['recursive', 'force', 'maxRetries', 'retryDelay']);
      const snapshot = { ...options };
      await run(async () => {
        const { target } = await locate(path);
        guardDirectory(target);
        await rm(target, snapshot);
      });
    },
    async utimes(path: string, atime: fs.TimeLike, mtime: fs.TimeLike) {
      const handle = await reader(path);
      try {
        await handle.utimes(atime, mtime);
      } finally {
        await handle.close();
      }
    },
    async exists(path: string) {
      return run(async () => !!(await locate(path)).info);
    },
    async stat(path: string) {
      return run(async () => {
        const { target, info } = await locate(path);
        return info ?? lstat(target);
      });
    },
    async rename(from: string, to: string) {
      await run(async () => {
        const source = await locate(from);
        const dest = await locate(to, true);
        await source.verify();
        guardDirectory(source.target);
        guardDirectory(dest.target);
        await rename(source.target, dest.target);
      });
    },
    async unlink(path: string) {
      await run(async () => unlink((await locate(path)).target));
    }
  };

  const tree = treeMethods(store, keyFor, {
    list: (path?: string) =>
      run(async () => {
        const { target } = await locate(path ?? '', path === undefined, path === undefined);
        return (await readdir(target)).filter(entry => !staged(join(target, entry)));
      }),
    open: (path?: string) =>
      run(async () => {
        const { target, info, verify } = await locate(path ?? '', path === undefined, path === undefined);
        const dir = await opendir(target);
        // Dir buffers names. Recheck the parent and child before exposing each one.
        function inspectEntry(name: string) {
          return run(async () => {
            await verify();
            if (!same(info, await inspect(target))) throw failure('ESTALE');
            const child = join(target, name);
            if (staged(child)) return undefined;
            return inspect(child);
          });
        }
        return { dir, inspectEntry };
      })
  });
  return { ...store, ...dataMethods(keyFor, read, write), ...tree };
}

export type FileStore = ReturnType<typeof createFileStore>;

import { lstat, mkdir, readFile, writeFile, appendFile, readdir, rename, unlink, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import * as framework from 'alemonjs';
import { getDbConfig, storeBinding, type StoreOptions } from './config.js';

function segment(name: string) {
  if (
    !name ||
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

  async function locate(path: string, parents = false, listRoot = false) {
    const parts = [...namespace, ...(listRoot ? [] : path.split('/').map(segment))];
    let target = root;
    if (parents) await mkdir(root, { recursive: true, mode: 0o700 });
    await inspect(root);
    for (const [index, part] of parts.entries()) {
      target = join(target, part);
      const info = await inspect(target);
      if (parents && !info && (listRoot || index < parts.length - 1)) {
        await mkdir(target, { recursive: true, mode: 0o700 });
      }
    }
    return target;
  }

  async function read(path: string): Promise<Buffer>;
  async function read(path: string, encoding: BufferEncoding): Promise<string>;
  async function read(path: string, encoding?: BufferEncoding): Promise<string | Buffer> {
    const file = await locate(path);
    return encoding ? readFile(file, encoding) : readFile(file);
  }

  return {
    readFile: read,
    async writeFile(path: string, data: string | Uint8Array) {
      await writeFile(await locate(path, true), data, { mode: 0o600 });
    },
    async appendFile(path: string, data: string | Uint8Array) {
      await appendFile(await locate(path, true), data, { mode: 0o600 });
    },
    async mkdir(path: string) {
      await mkdir(await locate(path, true), { recursive: true, mode: 0o700 });
    },
    async readdir(path?: string) {
      return readdir(await locate(path ?? '', path === undefined, path === undefined));
    },
    async exists(path: string) {
      return !!(await inspect(await locate(path)));
    },
    async stat(path: string) {
      return stat(await locate(path));
    },
    async rename(from: string, to: string) {
      await rename(await locate(from), await locate(to, true));
    },
    async unlink(path: string) {
      await unlink(await locate(path));
    }
  };
}

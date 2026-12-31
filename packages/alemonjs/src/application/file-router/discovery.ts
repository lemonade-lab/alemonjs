import { testRegExp } from '../../common/regexp.js';
import { readdirSync, type Dirent, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileSuffixMiddleware, fileSuffixResponse } from '../../common/variable.js';
import type { FileRouterStore } from '../../types/cycle/index.js';

export const createEventName = (url: string, appKey: string) => {
  let uri = url;

  if (process.platform === 'win32') {
    uri = uri.replace(/\\/g, '/');
  }
  const names = uri.split('/').filter(item => item !== '');

  names.pop();

  return `${appKey}:${names.join(':')}`;
};

type DirectoryFile = { path: string; name: string };

function walk(dir: string, visit: (path: string, item: Dirent) => void, roots?: ReadonlySet<string>) {
  if (!existsSync(dir)) {
    return;
  }
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);

    if (item.isDirectory()) {
      // A nested scan root owns its subtree and is visited in the configured order.
      if (!roots?.has(path)) {
        walk(path, visit, roots);
      }
    } else if (item.isFile()) {
      visit(path, item);
    }
  }
}

export function getRecursiveDirFiles(dir: string, condition: (item: Dirent) => boolean = item => fileSuffixResponse.test(item.name)) {
  const files: DirectoryFile[] = [];

  walk(dir, (path, item) => {
    if (condition(item)) {
      files.push({ path, name: item.name });
    }
  });

  return files;
}

export type FileRouterOptions = {
  /** Response roots relative to the entry. Defaults to ['apps', 'response']. */
  response?: string | readonly string[];
  /** Application middleware roots. Defaults to ['middleware']. */
  middleware?: string | readonly string[];
  /** Patterns match the base name including the extension. */
  responsePattern?: RegExp;
  middlewarePattern?: RegExp;
};

export type DiscoveredFile = {
  kind: keyof FileRouterStore;
  input: string;
  path: string;
  name: string;
};

function directories(input: string, paths: string | readonly string[]) {
  const roots = new Set<string>();

  for (const path of typeof paths === 'string' ? [paths] : paths) {
    if (!path) {
      throw new TypeError('[alemonjs/router] 目录名不能为空，入口所在目录请使用 "."');
    }
    roots.add(resolve(input, path));
  }

  return roots;
}

/** Pass the entry file (import.meta.url or __filename), not the working directory. */
export function discoverFiles(entry: string | URL, options: FileRouterOptions = {}): DiscoveredFile[] {
  const input = dirname(typeof entry === 'string' && !entry.startsWith('file:') ? resolve(entry) : fileURLToPath(entry));
  const responses = directories(input, options.response ?? ['apps', 'response']);
  const middleware = directories(input, options.middleware ?? ['middleware']);
  const roots = new Set([...responses, ...middleware]);
  const { responsePattern = fileSuffixResponse, middlewarePattern = fileSuffixMiddleware } = options;
  const files: DiscoveredFile[] = [];

  for (const root of roots) {
    const isResponse = responses.has(root);
    const isGlobal = middleware.has(root);
    const allowMiddleware = isGlobal || root !== join(input, 'apps');

    walk(
      root,
      (path, { name }) => {
        if (isResponse && testRegExp(responsePattern, name)) {
          files.push({ path, name, input, kind: 'response' });
        } else if (allowMiddleware && testRegExp(middlewarePattern, name)) {
          files.push({ path, name, input, kind: isGlobal ? 'middleware' : 'responseMiddleware' });
        }
      },
      roots
    );
  }

  return files;
}

/** Bind at registration so aliases and multiple mounts get independent state keys. */
export function createFileRouterFromFiles(files: readonly DiscoveredFile[]) {
  return {
    fileRouter(appName: string): FileRouterStore {
      const store: FileRouterStore = { response: [], responseMiddleware: {}, middleware: [] };

      for (const { input, path, name, kind } of files) {
        const stateKey = dirname(path) === input ? appName : createEventName(relative(input, path), appName);
        const item = { input, dir: dirname(path), path, name, stateKey, appName };

        if (kind === 'responseMiddleware') {
          const previous = store.responseMiddleware[stateKey];

          if (previous && previous.path !== path) {
            console.warn(`[alemonjs/router] 目录中间件冲突 ${stateKey}，沿用最后注册的 ${path}，已覆盖 ${previous.path}`);
          }
          store.responseMiddleware[stateKey] = item;
        } else {
          store[kind].push(item);
        }
      }

      return store;
    }
  };
}

export function createFileRouter(entry: string | URL, options?: FileRouterOptions) {
  return createFileRouterFromFiles(discoverFiles(entry, options));
}

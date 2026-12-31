import type { FileRouterStore, FileTreeNode, StoreChildrenApp, StoreMiddlewareItem, StoreResponseItem } from '../../types/index.js';
import { buildFileTree, createTreeNode, mergeFileTree } from './tree.js';

type MountedFiles = Pick<StoreChildrenApp, 'response' | 'middleware' | 'middlewareResponse'>;
type Phase = 'response' | 'middleware';

const emptyFiles = (): FileRouterStore => ({ response: [], responseMiddleware: {}, middleware: [] });

/** A registration replaces only discovered files. Legacy push* calls stay additive. */
export class FileRegistration {
  #pushed = emptyFiles();
  #registered?: FileRouterStore;

  register(files?: FileRouterStore) {
    this.#registered = files;

    return files ?? emptyFiles();
  }

  pushResponse(files: StoreResponseItem[]) {
    this.#pushed.response = this.#pushed.response.concat(files);
  }

  pushResponseMiddleware(files: FileRouterStore['responseMiddleware']) {
    this.#pushed.responseMiddleware = { ...this.#pushed.responseMiddleware, ...files };
  }

  pushMiddleware(files: StoreMiddlewareItem[]) {
    this.#pushed.middleware = this.#pushed.middleware.concat(files);
  }

  snapshot(): MountedFiles {
    const { middleware, responseMiddleware, response } = this.#pushed;
    const files = this.#registered;

    return {
      middleware: files ? middleware.concat(files.middleware) : middleware,
      middlewareResponse: files ? { ...responseMiddleware, ...files.responseMiddleware } : responseMiddleware,
      response: files ? response.concat(files.response) : response
    };
  }
}

/** The host provides only ready applications in dispatch order and its invalidation version. */
export type FileSource = {
  version(): number | undefined;
  apps(): MountedFiles[];
};

export class FileView<T> {
  #version?: number;
  #value: T;
  #source: FileSource;
  #read: (apps: MountedFiles[]) => T;

  constructor(source: FileSource, read: (apps: MountedFiles[]) => T) {
    this.#source = source;
    this.#read = read;
  }

  get value(): T {
    const version = this.#source.version();

    // Scoped runtimes must never retain or reuse another application's snapshot.
    if (version === undefined) {
      return this.#read(this.#source.apps());
    }
    if (version !== this.#version) {
      this.#value = this.#read(this.#source.apps());
      this.#version = version;
    }

    return this.#value;
  }
}

export class FileTreeView extends FileView<FileTreeNode> {
  constructor(source: FileSource, phase: Phase) {
    super(source, apps => {
      const root = createTreeNode();

      for (const app of apps) {
        const files = app[phase] ?? [];
        const gates = phase === 'response' ? app.middlewareResponse : undefined;

        if (files.length || (gates && Object.keys(gates).length)) {
          mergeFileTree(root, buildFileTree(files, gates));
        }
      }

      return root;
    });
  }
}

export function findDirectoryMiddleware(app: MountedFiles, stateKey: string): StoreResponseItem[] {
  const found: StoreResponseItem[] = [];
  const parts = stateKey.split(':');

  while (parts.length) {
    const gate = app.middlewareResponse?.[parts.join(':')];

    if (gate) {
      found.push(gate);
    }
    parts.pop();
  }

  return found;
}

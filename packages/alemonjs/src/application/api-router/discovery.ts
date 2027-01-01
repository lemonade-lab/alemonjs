import { lstatSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const suffixes = ['.js', '.jsx', '.mjs', '.cjs', '/index.js', '/index.jsx', '/index.mjs', '/index.cjs', '.ts', '.tsx', '/index.ts', '/index.tsx'];
const middlewareSuffixes = ['.ts', '.js', '.cjs', '.mjs', '.tsx', '.jsx'];

export type ApiRouterOptions = {
  middlewareBoundary?: 'filesystem' | 'entry' | 'api';
  cache?: boolean;
  /** Opt in only when Node resolves the same path to the same URL throughout a mount. */
  moduleCache?: boolean;
  brokenMiddlewareLink?: 'reject' | 'ignore';
};

// Cache only the candidate names. A directory timestamp is not a reliable
// signal that an authorization middleware was added or removed.
export type MiddlewareCache = Map<string, string[]>;
const maxDirectories = 256;

// Only candidates which could supersede the selected route or extend its
// middleware chain need a separate check. The snapshot validates all hits.
export type ApiProbes = { higher: string[]; absent: string[] };
const optional = { throwIfNoEntry: false } as const;
const isFile = (path: string) => statSync(path, optional)?.isFile();

// A dangling link still declares a middleware. Never treat a filesystem
// failure or a directory named _middleware.js as an absent permission check.
function middlewareState(path: string, ignoreBroken: boolean) {
  const entry = lstatSync(path, optional);

  if (!entry) {
    return 'absent';
  }
  if (entry.isFile()) {
    return 'file';
  }
  if (!entry.isSymbolicLink()) {
    return 'invalid';
  }
  try {
    const target = statSync(path, optional);

    if (target) {
      return target.isFile() ? 'file' : 'invalid';
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ELOOP') {
      throw error;
    }
  }

  return ignoreBroken ? 'absent' : 'invalid';
}

export function matchesChanged(probes: ApiProbes, options: ApiRouterOptions) {
  if (probes.higher.some(isFile)) {
    return true;
  }
  // In strict mode any directory entry (even a broken link) invalidates
  // an absent candidate. Never cache absence across execution boundaries.
  const ignore = options.brokenMiddlewareLink === 'ignore';

  for (let i = 0; i < probes.absent.length; i++) {
    const path = probes.absent[i];

    if (ignore ? middlewareState(path, true) !== 'absent' : lstatSync(path, optional)) {
      return true;
    }
  }

  return false;
}

function middlewareCandidates(dir: string, cache?: MiddlewareCache): string[] {
  let candidates = cache?.get(dir);

  if (!candidates) {
    candidates = middlewareSuffixes.map(suffix => join(dir, '_middleware' + suffix));
    if (cache) {
      if (cache.size >= maxDirectories) {
        const oldest = cache.keys().next().value;

        if (oldest !== undefined) {
          cache.delete(oldest);
        }
      }
      cache.set(dir, candidates);
    }
  }

  return candidates;
}

export function resolveApiEntry(entry: string | URL) {
  return typeof entry === 'string' && !entry.startsWith('file:') ? resolve(entry) : fileURLToPath(entry);
}

export function apiDirectory(entry: string | URL) {
  return join(dirname(resolveApiEntry(entry)), 'route', 'api');
}

export function hasApiFiles(entry: string | URL) {
  const base = apiDirectory(entry);
  const stat = statSync(base, { throwIfNoEntry: false });

  return stat ? stat.isDirectory() : Boolean(findApiModule(base));
}

export function findApiModule(base: string) {
  return selectModule(base);
}

function selectModule(base: string, higher?: string[]) {
  for (const suffix of suffixes) {
    const path = base + suffix;

    if (isFile(path)) {
      return path;
    }
    higher?.push(path);
  }

  return '';
}

export function findApiMiddlewares(modulePath: string) {
  const files = collectFromDirectory(dirname(modulePath));

  if (!files) {
    throw new Error('Invalid API middleware file');
  }

  return files;
}

function collectFromDirectory(dir: string, boundary?: string, cache?: MiddlewareCache, absent?: string[], ignoreBroken = false) {
  const paths: string[] = [];

  // Legacy applications may share _middleware above route/api.
  while (true) {
    for (const file of middlewareCandidates(dir, cache)) {
      const state = middlewareState(file, ignoreBroken);

      if (state === 'invalid') {
        return;
      }
      if (state === 'file') {
        paths.push(file);
      } else {
        absent?.push(file);
      }
    }
    const parent = dirname(dir);

    if (parent === dir || dir === boundary) {
      return paths.reverse();
    }
    dir = parent;
  }
}

export type ApiDiscovery =
  | { status: 200; modulePath: string; middlewarePaths: string[] }
  | { status: 403 }
  | { status: 503; reason: 'changed' }
  | { status: 404; reason: 'file' | 'missing' };

/** Resolve one path relative to the API mount, without importing application code. */
export function discoverApiFiles(entry: string | URL, pathname: string, options: ApiRouterOptions = {}): ApiDiscovery {
  return resolveApiFiles(entry, pathname, options);
}

export function resolveApiFiles(entry: string | URL, pathname: string, options: ApiRouterOptions, cache?: MiddlewareCache, probes?: ApiProbes): ApiDiscovery {
  const parts = pathname.split('/').filter(Boolean);

  if (parts.some(part => part === '..' || part === '.' || /[\\:\0]/.test(part))) {
    return { status: 403 };
  }
  const root = apiDirectory(entry);
  const base = join(root, ...parts);

  if (isFile(base)) {
    return { status: 404, reason: 'file' };
  }
  probes?.higher.push(base);
  const modulePath = selectModule(base, probes?.higher);

  if (!modulePath) {
    return { status: 404, reason: 'missing' };
  }

  const boundary = options.middlewareBoundary === 'api' ? root : options.middlewareBoundary === 'entry' ? dirname(resolveApiEntry(entry)) : undefined;
  // A sibling route/api.js still represents the logical root of route/api.
  const start = parts.length ? dirname(modulePath) : root;

  const middlewarePaths = collectFromDirectory(start, boundary, cache, probes?.absent, options.brokenMiddlewareLink === 'ignore');

  if (!middlewarePaths) {
    return { status: 503, reason: 'changed' };
  }

  return { status: 200, modulePath, middlewarePaths };
}

import { realpathSync } from 'node:fs';
import module from 'node:module';
import { basename, dirname, isAbsolute, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { observeGenerationPromises, stopObservingGenerationPromises, observeResult } from '../generation-promises.js';
import { runtimeScope, scopedResource } from '../../../common/runtime-scope.js';

type Resolution = { url: string; format?: string | null };
type RegisterHooks = (hooks: {
  resolve: (specifier: string, context: { parentURL?: string }, next: (specifier: string, context: unknown) => Resolution) => Resolution;
}) => unknown;

const generationKey = '__alemonjs_app_generation';
const generationQuery = '?' + generationKey + '=';

type Generation = { directories: Set<string>; urls?: Map<string, string>; users: number; retired: boolean };
const roots = new Map<string, Generation>();
const scopeKey = Symbol();
const globalGenerations = new Map<string, string>();

function currentGenerations() {
  return scopedResource(scopeKey, () => new Map<string, string>(), globalGenerations);
}
let nextGeneration = 0;
let hooksRegistered = false;

function dropGeneration(id: string) {
  roots.delete(id);
  if (!roots.size) {
    stopObservingGenerationPromises();
  }
}

function retire(id: string) {
  const state = roots.get(id);

  if (!state) {
    return;
  }
  state.retired = true;
  state.urls = undefined;
  if (state.users === 0) {
    dropGeneration(id);
  }
}

function clearScopedGenerations() {
  const generations = currentGenerations();

  for (const id of generations.values()) {
    retire(id);
  }
  generations.clear();
}

export function releaseAppGeneration(name: string, expected: string | undefined) {
  if (!expected) {
    return;
  }
  const generations = currentGenerations();

  if (generations.get(name) !== expected) {
    return;
  }
  generations.delete(name);
  retire(expected);
}

// An old callback may still perform a lazy import after its app was replaced.
export function retainGeneration(id: string | undefined) {
  if (!id) {
    return;
  }
  const state = roots.get(id);

  if (!state) {
    return;
  }
  state.users++;
  let done = false;

  return () => {
    if (done) {
      return;
    }
    done = true;
    state.users--;
    if (state.retired && state.users === 0) {
      dropGeneration(id);
    }
  };
}

// A delayed callback owns its original resolution scope, not the current
// generation of the same name. Only put it back into the hook during use.
export function captureGeneration(id: string | undefined) {
  const state = id && roots.get(id);

  return () => {
    if (!state) {
      return;
    }
    if (!roots.has(id)) {
      observeGenerationPromises();
      roots.set(id, state);
    }

    return retainGeneration(id);
  };
}

function contains(root: string, file: string) {
  const path = relative(root, file);

  return !isAbsolute(path) && !path.split(sep).some(part => part === '..' || part === 'node_modules');
}

export const prepareAppGeneration = (appName: string, rootDir: string) => {
  if (!hooksRegistered) {
    const registerHooks = (module as typeof module & { registerHooks?: RegisterHooks }).registerHooks;

    if (!registerHooks) {
      throw new Error('Application hot reload requires Node.js 22.19.0 or newer with module.registerHooks');
    }
    registerHooks({
      resolve(specifier, context, next) {
        const resolved = next(specifier, context);

        if (!resolved.url.startsWith('file:') || !context.parentURL?.startsWith('file:')) {
          return resolved;
        }
        // The direct entry already carries the framework's exact generation.
        // Still call next() first so user loaders can rewrite every request.
        if (
          context.parentURL === import.meta.url
          && resolved.format === 'module'
          && resolved.url === specifier
          && specifier.includes(generationQuery)
          && !specifier.includes('.cjs?')
        ) {
          return resolved;
        }
        const parentURL = context.parentURL;

        if (!resolved.url.includes(generationKey) && !parentURL.includes(generationKey)) {
          return resolved;
        }
        const url = new URL(resolved.url);
        const generation = url.searchParams.get(generationKey) ?? new URL(parentURL).searchParams.get(generationKey);
        const directories = roots.get(generation)?.directories;

        if (!directories) {
          return resolved;
        }
        const file = fileURLToPath(url);
        const local = Array.from(directories).some(root => contains(root, file));

        if (!local) {
          return resolved;
        }
        if (resolved.format?.startsWith('commonjs') || url.pathname.endsWith('.cjs')) {
          throw new Error('Application hot reload requires ESM for package code: ' + fileURLToPath(url));
        }

        url.searchParams.set(generationKey, generation);

        return { ...resolved, url: url.href };
      }
    });
    hooksRegistered = true;
  }

  const root = realpathSync.native(rootDir);
  // ESM jobs survive disposal. Reserve synchronously across scopes before
  // deactivating a healthy mount. Failed imports can also populate the cache.
  const limit = Number(process.env.ALEMON_APP_RELOAD_LIMIT);

  if (Number.isSafeInteger(limit) && limit > 0 && nextGeneration >= limit) {
    throw Object.assign(new Error('Application reload limit reached. Rotate the process before reloading again.'), {
      code: 'ALEMON_APP_RELOAD_LIMIT',
      limit
    });
  }
  const generation = String(++nextGeneration);
  let activated = false;

  return () => {
    if (activated) {
      return;
    }
    const generations = currentGenerations();
    const previous = generations.get(appName);

    activated = true;
    if (previous) {
      retire(previous);
    }
    runtimeScope.getStore()?.cleanups.add(clearScopedGenerations);
    observeGenerationPromises();
    roots.set(generation, { directories: new Set([root]), users: 0, retired: false });
    generations.set(appName, generation);
  };
};

export const getAppGeneration = (appName: string) => (roots.size ? currentGenerations().get(appName) : undefined);

// Only the current app generation may extend its own ESM dependency scope.
export function includeApiDirectory(generation: string | undefined, entryDir: string) {
  if (generation && entryDir) {
    roots.get(generation)?.directories.add(realpathSync.native(entryDir));
  }
}

// Cache the specifier, never the resolution. Custom Node hooks still run
// on every import, including when their result depends on request context.
function fileSpecifier(path: string, generation?: string) {
  if (!generation) {
    return pathToFileURL(path).href;
  }
  const state = roots.get(generation);
  const cached = state?.urls?.get(path);

  if (cached) {
    return cached;
  }
  const url = pathToFileURL(path).href + generationQuery + generation;

  if (state && !state.retired && isAbsolute(path)) {
    const urls = (state.urls ??= new Map<string, string>());

    if (urls.size >= 64) {
      urls.delete(urls.keys().next().value);
    }
    urls.set(path, url);
  }

  return url;
}

export const importAppFile = (path: string, generation?: string) => {
  const url = fileSpecifier(path, generation);
  const release = retainGeneration(generation);

  return release ? observeResult(() => import(url), release, generation) : import(url);
};

// Resolve links before importing. Node may otherwise remember the old target
// even with a fresh generation query. Scope external dependencies to the
// linked file's directory, never the filesystem root or node_modules itself.
export function importApiFile(path: string, generation?: string, real = realpathSync.native(path)) {
  const directories = generation && roots.get(generation)?.directories;

  if (directories && real !== path) {
    const target = dirname(real);

    if (
      target !== dirname(target)
      && basename(target) !== 'node_modules'
      && Array.from(directories).some(root => contains(root, path))
      && !Array.from(directories).some(root => contains(root, real) || contains(target, root))
    ) {
      directories.add(target);
    }
  }

  return importAppFile(real, generation);
}

// Internal diagnostics for lifecycle tests. Never expose application paths.
export function generationStats() {
  let directories = 0;
  let retired = 0;
  let users = 0;

  for (const scope of roots.values()) {
    directories += scope.directories.size;
    users += scope.users;
    if (scope.retired) {
      retired++;
    }
  }

  return { generations: roots.size, directories, retired, users };
}

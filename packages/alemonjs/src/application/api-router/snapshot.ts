import { lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { matchesChanged, type ApiProbes, type ApiDiscovery, type ApiRouterOptions } from './discovery.js';
import { sameRevision, verifyNamespace, type FileRevision } from './revision.js';

type Match = Extract<ApiDiscovery, { status: 200 }>;
const missing = { status: 404, reason: 'missing' } as const;
const changed = { status: 503, reason: 'changed' } as const;

const metadata = { bigint: true, throwIfNoEntry: false } as const;

function identify(path: string) {
  try {
    const real = realpathSync.native(path);
    const stat = statSync(real, metadata);

    if (!stat) {
      return;
    }

    return { real, stat };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;

    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      throw error;
    }
  }
}

// A child link can point back into the old tree after its parent switches.
// Check each logical directory independently, starting with the endpoint.
// Most requests have only one group and need no directory lookup table.
type DirectoryCheck = { parent: string; real: string; paths: string[]; mixed?: boolean };
type PinnedFile = FileRevision & { direct?: boolean };

function directoryChecks(files: Map<string, PinnedFile>) {
  if (files.size < 2 || process.platform === 'win32') {
    return;
  }
  const groups: DirectoryCheck[] = [];
  let byParent: Map<string, DirectoryCheck> | undefined;

  for (const [path, file] of files) {
    const parent = dirname(path);
    const real = dirname(file.real);
    let group = groups[0];

    if (group && group.parent !== parent) {
      byParent ??= new Map();
      group = byParent.get(parent);
    }
    if (!group) {
      group = { parent, real, paths: [] };
      groups.push(group);
      byParent?.set(parent, group);
    }
    if (group.real !== real) {
      group.mixed = true;
    }
    group.paths.push(path);
    file.direct = group.real === real && basename(path) === basename(file.real) && file.stat.nlink === 1n;
  }

  // Middleware is registered outermost first. Validate in the opposite
  // direction: a switch during child resolution must still reach its parent.
  if (groups.length > 1) {
    groups.sort((a, b) => b.parent.length - a.parent.length);
  }

  return groups;
}

// A child can stay on the old tree after an ancestor switches. That
// ancestor may have no selected guard, hence no DirectoryCheck. Only
// recheck missing candidates below the first divergent path component.
function redirectedGuards(files: Map<string, PinnedFile>, directories: DirectoryCheck[] | undefined, probes: ApiProbes) {
  if (directories?.every(group => !group.mixed && group.parent === group.real)) {
    return;
  }
  let prefix: string | undefined;

  for (const [path, file] of files) {
    if (path === file.real) {
      continue;
    }
    let parent = dirname(path);

    while (parent !== dirname(parent) && !file.real.startsWith(parent + sep)) {
      if (!prefix || parent.length + 1 < prefix.length) {
        prefix = parent + sep;
      }
      parent = dirname(parent);
    }
  }
  if (prefix) {
    return { higher: [], absent: probes.absent.filter(path => path.startsWith(prefix)) };
  }
}

function parentChanged(parent: string, expected: string) {
  try {
    return realpathSync.native(parent) !== expected;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;

    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      throw error;
    }

    return true;
  }
}

// Pin the logical middleware chain, concrete targets and file revisions before
// the first async import. Never replay imports, middleware or a business handler.
export function captureApiFiles(match: Match, probes: ApiProbes, options: ApiRouterOptions) {
  const boundary = options.middlewareBoundary;
  const linkPolicy = options.brokenMiddlewareLink;

  function policyChanged() {
    return options.middlewareBoundary !== boundary || options.brokenMiddlewareLink !== linkPolicy;
  }
  function disappeared(path: string) {
    return path !== match.modulePath && lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ? changed : missing;
  }
  const files = new Map<string, PinnedFile>();

  for (const path of [match.modulePath, ...match.middlewarePaths]) {
    const file = identify(path);

    if (!file) {
      return disappeared(path);
    }
    if (!file.stat.isFile()) {
      return changed;
    }
    files.set(path, file);
  }

  const directories = directoryChecks(files);
  const guardProbes = redirectedGuards(files, directories, probes);

  function validateFile(path: string) {
    const original = files.get(path);
    const current = identify(path);

    if (!current) {
      return disappeared(path);
    }
    if (!current.stat.isFile() || !sameRevision(original, current)) {
      return changed;
    }
  }

  function validateModule(path: string, namespace: object) {
    let reason: typeof missing | typeof changed | undefined;
    const valid = verifyNamespace(namespace, files.get(path), () => {
      reason = validateFile(path);

      return !reason;
    });

    if (!valid) {
      return reason ?? changed;
    }
  }

  function validateLeaf(path: string, original: PinnedFile) {
    if (original.direct) {
      const stat = lstatSync(path, metadata);

      if (stat?.isFile() && stat.nlink === 1n && sameRevision(original, { real: original.real, stat })) {
        return;
      }
    }

    return validateFile(path);
  }

  function validateSelection() {
    if (policyChanged()) {
      return changed;
    }
    for (const [path, original] of files) {
      const reason = validateLeaf(path, original);

      if (reason) {
        return reason;
      }
    }
    if (matchesChanged(probes, options)) {
      return changed;
    }
    // A file or leaf link may be replaced during the candidate scan even
    // when its parent still resolves to exactly the same directory.
    if (!directories) {
      for (const path of files.keys()) {
        const reason = validateFile(path);

        if (reason) {
          return reason;
        }
      }

      return;
    }
    for (const group of directories) {
      if (!group.mixed) {
        for (const path of group.paths) {
          const reason = validateLeaf(path, files.get(path));

          if (reason) {
            return reason;
          }
        }
        // Resolve the parent after its leaves, deepest directory first.
        if (!parentChanged(group.parent, group.real)) {
          continue;
        }
      }
      // A group of external leaf links may share a target directory.
      for (const path of group.paths) {
        const reason = validateFile(path);

        if (reason) {
          return reason;
        }
      }
    }
  }

  function validate() {
    const reason = validateSelection();

    if (reason) {
      return reason;
    }
    if (guardProbes && matchesChanged(guardProbes, options)) {
      return changed;
    }
  }

  function vanished(error: unknown, path: string) {
    const cause = error as NodeJS.ErrnoException & { url?: string };

    if (cause?.code !== 'ENOENT' && cause?.code !== 'ERR_MODULE_NOT_FOUND' && cause?.code !== 'ENOTDIR') {
      return false;
    }
    const url = typeof cause.url === 'string' ? cause.url.split(/[?#]/, 1)[0] : undefined;

    return [path, files.get(path).real].some(file => (cause.path === file || url === pathToFileURL(file).href) && !identify(file));
  }

  return { validate, validateFile, validateModule, policyChanged, disappeared, vanished, real: (path: string) => files.get(path).real };
}

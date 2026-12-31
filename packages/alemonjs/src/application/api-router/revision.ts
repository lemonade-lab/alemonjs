import { createHash } from 'node:crypto';
import { readFileSync, type BigIntStats } from 'node:fs';
import { isModuleNamespaceObject } from 'node:util/types';

export type FileRevision = { real: string; stat: BigIntStats };

type RevisionKey = { real: string; stat: Pick<BigIntStats, 'dev' | 'ino' | 'size' | 'mtimeNs' | 'ctimeNs'> };

export function sameRevision(original: RevisionKey, current: FileRevision) {
  const a = original.stat;
  const b = current.stat;

  return original.real === current.real && a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}

// A native namespace survives clearCache() and may be returned to multiple
// routers. A new ESM generation has its own namespace. Do not retain loaders
// or impose module identity on plain objects produced by custom loaders.
type LoadedRevision = { file: RevisionKey; digest: string; valid: boolean };
const revisions = new WeakMap<object, LoadedRevision | null>();

// A changed dependency rebuilds the ESM graph even for unchanged API files.
// Share immutable evidence only after independently verifying both metadata
// and bytes. Weak slots do not keep old paths or namespaces alive.
const recent: WeakRef<LoadedRevision>[] = [];
let cursor = 0;

export function verifyNamespace(namespace: object, file: FileRevision, stable: () => boolean) {
  if (!isModuleNamespaceObject(namespace)) {
    return true;
  }
  const previous = revisions.get(namespace);

  if (previous === null) {
    return false;
  }
  if (previous && sameRevision(previous.file, file)) {
    return previous.valid;
  }

  // A first import straddling an edit has no trustworthy baseline.
  if (!previous) {
    revisions.set(namespace, null);
  }
  if (!stable()) {
    return false;
  }

  // Read only on first load and metadata changes. An identical rewrite,
  // chmod or rename away and back need not break a legacy application.
  const digest = createHash('sha256').update(readFileSync(file.real)).digest('hex');

  if (!stable()) {
    return false;
  }
  const valid = !previous || (previous.file.real === file.real && previous.digest === digest);

  if (valid) {
    for (const ref of recent) {
      const entry = ref.deref();

      if (entry?.digest === digest && sameRevision(entry.file, file)) {
        revisions.set(namespace, entry);

        return true;
      }
    }
  }

  // Node keeps ESM namespaces alive. Retain only the fields compared above,
  // not the full BigIntStats (including dates and unused metadata).
  const { dev, ino, size, mtimeNs, ctimeNs } = file.stat;
  const key = { real: file.real, stat: { dev, ino, size, mtimeNs, ctimeNs } };

  const revision = { file: key, digest: previous?.digest ?? digest, valid };

  revisions.set(namespace, revision);
  if (valid) {
    recent[cursor] = new WeakRef(revision);
    cursor = (cursor + 1) % 32;
  }

  return valid;
}

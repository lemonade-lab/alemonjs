import { writeAtomicFileSync } from '../file-storage.js';
import { openSync, closeSync, mkdirSync, existsSync, readdirSync, readFileSync, realpathSync, statSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import YAML from 'yaml';

type Mapping = Record<string, any>;
export const mapping = (value: unknown): value is Mapping => !!value && typeof value === 'object' && !Array.isArray(value);
export function mergeConfig(base: Mapping, patch: Mapping): Mapping {
  const result = { ...base };

  for (const [key, value] of Object.entries(patch)) {
    const old = Object.hasOwn(base, key) ? base[key] : undefined;
    const next = mapping(old) && mapping(value) ? mergeConfig(old, value) : value;

    Object.defineProperty(result, key, { value: next, enumerable: true, writable: true, configurable: true });
  }

  return result;
}

export function isFragment(path: string, name: string) {
  return basename(path) === 'alemon.config.yaml' && /^alemon\.config\..+\.yaml$/.test(name);
}

export function readConfigFiles(path: string) {
  const dir = dirname(path);
  const extra
    = basename(path) === 'alemon.config.yaml' && existsSync(dir)
      ? readdirSync(dir, { withFileTypes: true })
          .filter(e => e.isFile() && isFragment(path, e.name))
          .map(e => e.name)
          .sort()
      : [];
  const files = [path, ...extra.map(name => join(dir, name))].map(file => {
    // A missing main file is a virtual empty document. Fragments still participate.
    let raw: string | undefined;

    try {
      raw = readFileSync(file, 'utf8');
    } catch (error) {
      if (file !== path || (error as NodeJS.ErrnoException).code !== 'ENOENT') { throw error; }
    }
    const doc: YAML.Document = YAML.parseDocument(raw ?? '', { prettyErrors: false });

    if (doc.errors.length) {
      throw new Error(basename(file) + ' YAML 解析失败');
    }
    const value = doc.toJS() ?? {};

    if (!mapping(value)) {
      throw new Error(basename(file) + ' 顶层必须是映射');
    }
    if (!doc.contents || YAML.isScalar(doc.contents)) {
      doc.contents = YAML.parseDocument('{}').contents;
    }

    return { file, raw, doc, value };
  });
  const data = files.reduce((v, f) => mergeConfig(v, f.value), {} as Mapping);
  const revision = JSON.stringify(files.map(f => [f.file, f.raw]));

  return { files, data, revision };
}

type Snapshot = ReturnType<typeof readConfigFiles>;

function replace(file: string, text: string) {
  file = realpathSync(file);
  writeAtomicFileSync(file, text, statSync(file).mode & 0o777);
}

// Update existing leaves in their owning file. Deletion must also remove shadowed defaults.
export function writeConfigFiles(snapshot: Snapshot, next: Mapping, singleOutput?: string) {
  const { files, data } = snapshot;
  const changed = new Set<Snapshot['files'][number]>();

  function update(path: string[], before: Mapping, after: Mapping) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      const keys = [...path, key];

      if (!Object.hasOwn(after, key)) {
        for (const f of files) {
          if (f.doc.hasIn(keys)) {
            f.doc.deleteIn(keys);
            changed.add(f);
          }
        }
        continue;
      }
      const old = Object.hasOwn(before, key) ? before[key] : undefined;
      const value = after[key];

      if (isDeepStrictEqual(old, value)) {
        continue;
      }
      if (mapping(old) && mapping(value)) {
        update(keys, old, value);
        continue;
      }
      const owners = Object.hasOwn(before, key) ? files.filter(f => f.doc.hasIn(keys)) : [];
      const owner = owners.at(-1) ?? files.filter(f => path.length && f.doc.hasIn(path)).at(-1) ?? files[0];

      owner.doc.setIn(keys, value);
      changed.add(owner);
    }
  }
  const writes = new Map<Snapshot['files'][number], string>();

  if (files.length === 1 && singleOutput !== undefined) {
    writes.set(files[0], singleOutput);
  } else {
    update([], data, next);
    for (const f of changed) {
      writes.set(f, f.doc.toString({ lineWidth: 0 }));
    }
    const result = files.reduce((v, f) => mergeConfig(v, writes.has(f) ? YAML.parse(writes.get(f)) : f.value), {});

    if (!isDeepStrictEqual(result, next)) {
      throw new Error('无法安全写回配置');
    }
  }
  commitFiles(snapshot, new Map([...writes].map(([f, text]) => [f.file, text])));
}

function commitFiles(snapshot: Snapshot, writes: Map<string, string | null>) {
  const { files } = snapshot;

  if (readConfigFiles(files[0].file).revision !== snapshot.revision) {
    throw new Error('配置已更新，请刷新');
  }
  const previous = new Map(files.map(f => [f.file, f.raw]));
  const undo: Array<() => void> = [];

  try {
    for (const [file, text] of writes) {
      const raw = previous.get(file);

      if (raw === undefined) {
        if (text === null || !Object.keys(YAML.parse(text) ?? {}).length) { continue; }
        mkdirSync(dirname(file), { recursive: true });
        const fd = openSync(file, 'wx', 0o600);

        undo.push(() => rmSync(file));
        try {
          writeFileSync(fd, text);
        } finally {
          closeSync(fd);
        }
      } else if (text === null) {
        const mode = statSync(file).mode & 0o777;

        rmSync(file);
        undo.push(() => writeFileSync(file, raw, { flag: 'wx', mode }));
      } else {
        replace(file, text);
        undo.push(() => replace(file, raw));
      }
    }
  } catch (error) {
    for (const restore of undo.reverse()) {
      restore();
    }
    throw error;
  }
}

// Keep the original YAML pairs (including key and value comments) when moving sections.
function mergePairs(base: YAML.Pair, patch: YAML.Pair): YAML.Pair {
  const left = base.value;
  const right = patch.value;

  if (!YAML.isMap(left) || !YAML.isMap(right)) {
    return patch;
  }
  for (const entry of right.items) {
    const index = left.items.findIndex(item => String(item.key) === String(entry.key));

    if (index < 0) {
      left.items.push(entry);
    } else {
      left.items[index] = mergePairs(left.items[index], entry);
    }
  }

  return base;
}

// Plan every move against one snapshot. A shared fragment can be both source and destination.
export function moveConfigSections(snapshot: Snapshot, names: string[], split: boolean) {
  const { files, data } = snapshot;
  const main = files[0];
  const drafts = new Map(files.map(f => [f.file, { doc: f.doc, expected: { ...f.value } }]));
  const targets = new Set<string>();
  const sources = new Set<string>();

  for (const name of names) {
    const target = split ? join(dirname(main.file), 'alemon.config.' + name.replace('/', '.') + '.yaml') : main.file;

    if (split && targets.has(target)) {
      throw new Error('插件配置文件名冲突');
    }
    targets.add(target);
    let section: YAML.Pair | undefined;

    for (const f of files) {
      if (!Object.hasOwn(f.value, name)) {
        continue;
      }
      if (!YAML.isMap(f.doc.contents)) {
        throw new Error('配置节结构无效');
      }
      const pair = f.doc.contents.items.find(item => String(item.key) === name);

      if (!pair) {
        throw new Error('无法定位配置节');
      }
      section = section ? mergePairs(section, pair) : pair;
      if (f.file !== target) {
        f.doc.delete(name);
        Reflect.deleteProperty(drafts.get(f.file).expected, name);
        sources.add(f.file);
      }
    }
    if (!drafts.has(target)) {
      drafts.set(target, { doc: new YAML.Document({}), expected: {} });
    }
    const { doc, expected } = drafts.get(target);

    if (!section || !YAML.isMap(doc.contents)) {
      throw new Error('无法移动配置节');
    }
    const items = doc.contents.items;
    const index = items.findIndex(item => String(item.key) === name);

    if (index < 0) {
      doc.add(section);
    } else {
      items[index] = section;
    }
    expected[name] = data[name];
  }

  // Validate every affected document before creating any files. Commit destinations first.
  const writes = new Map<string, string | null>();

  for (const file of new Set([...targets, ...sources])) {
    const { doc, expected } = drafts.get(file);

    if (file !== main.file && !Object.keys(expected).length && !doc.comment && !doc.commentBefore) {
      writes.set(file, null);
      continue;
    }
    const text = doc.toString({ lineWidth: 0 });

    if (!isDeepStrictEqual(YAML.parse(text), expected)) {
      throw new Error('移动后配置值不一致');
    }
    writes.set(file, text);
  }
  commitFiles(snapshot, writes);
}

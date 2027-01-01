import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire, isBuiltin } from 'node:module';
import { join } from 'node:path';
import { normalizeAppsConfig } from '../../common/apps-config.js';
import { getConfig } from '../../common/config.js';
import { catalog } from './console/replies.js';
import { traces } from './console/traces.js';
import { resolvePackageDir, resolvePackageEntryFromPackageJson } from './load-modules/loadChild.js';
import { listRuntimeApps } from './store.js';

// Resolve dependencies without importing a plugin or executing its entry.
function installation(name: string, loaded?: string) {
  const dir = resolvePackageDir(name);

  if (!dir) { return { installed: false, entry: false }; }
  const file = join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  const entry = resolvePackageEntryFromPackageJson(dir);
  const lookup = createRequire(file);
  const missing = Object.keys(pkg.dependencies ?? {}).filter(dep => {
    if (isBuiltin(dep) || Object.hasOwn(pkg.optionalDependencies ?? {}, dep)) { return false; }

    return !lookup.resolve.paths(dep)?.some(base => existsSync(join(base, dep, 'package.json')));
  });

  return {
    directory: realpathSync(dir),
    version: typeof pkg.version === 'string' ? pkg.version.slice(0, 64) : '',
    installed: true,
    entry: !!entry && existsSync(entry) && statSync(entry).isFile(),
    loadedEntry: !!loaded && !!entry && existsSync(entry) && realpathSync(entry) === loaded,
    missing: missing.slice(0, 10).map(dep => dep.slice(0, 214))
  };
}

// Leave headroom for the control envelope under the client's 256 KiB limit.
function bounded<T>(rows: T[]) {
  let remaining = 224 * 1024;
  const result: T[] = [];

  for (const row of rows) {
    remaining -= Buffer.byteLength(JSON.stringify(row)) + 1;
    if (remaining < 0) { break; }
    result.push(row);
  }

  return result;
}

export function pluginHealth(name?: string) {
  const configured = normalizeAppsConfig(getConfig().value.apps);
  const runtime = listRuntimeApps().filter(item => item.kind === 'plugin');
  const names = new Set([...configured, ...runtime].map(item => item.name));
  const commands = catalog();

  return bounded((name ? [name] : [...names].slice(0, 100)).map(key => {
    const app = runtime.find(item => item.name === key);
    const config = configured.find(item => item.name === key);
    const state = {
      name: key, enabled: config?.enabled ?? false, status: app?.status ?? 'absent',
      commands: commands.filter(item => item.app === key).length
    };

    try {
      return { ...state, ...installation(key, app?.mainPath) };
    } catch {
      return { ...state, invalid: true };
    }
  }));
}

// Only framework-generated trace labels and package names cross the control
// socket. Never export event bodies, platform identifiers, or exception text.
export function messageHealth(id?: string) {
  const records = traces();

  return bounded((id ? records.filter(row => row.id === id) : records.slice(0, 20)).map(({ id, time, result, truncated, steps }) => ({
    id, time, result, truncated,
    steps: steps.map(({ ms, label, plugin }) => ({ ms, label: label.slice(0, 40), plugin: plugin?.slice(0, 96) }))
  })));
}

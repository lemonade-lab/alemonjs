import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { getConfig } from '../../common/config.js';
import { normalizeAppsConfig } from '../../common/apps-config.js';
import { readConfigFiles } from '../../common/config-files.js';
import { validateAccessConfig } from '../../common/access-policy.js';
import { listRuntimeApps } from './store.js';
import { resolvePackageDir, resolvePackageEntryFromPackageJson } from './load-modules/loadChild.js';
import { catalog } from './console/replies.js';
import { commandStats } from './console/command-controls.js';
import { policies } from './console/operations-policy.js';
import { recentlyReplied } from './console/traces.js';

import { startupKeys } from './workbench-inspection.js';

export function compareConfig(restartKeys: readonly string[], port: number) {
  const config = getConfig();

  if (!config.path) { return { state: 'unavailable', changes: [] }; }
  try {
    const disk = readConfigFiles(config.path).data;

    validateAccessConfig(disk);
    const stored = config.storedValue;
    const effective = config.value;
    const keys = new Set([...Object.keys(disk), ...Object.keys(stored), ...restartKeys, 'apps', ...startupKeys]);
    const apps = listRuntimeApps().filter(app => app.kind === 'plugin');
    const enabled = normalizeAppsConfig(disk.apps).filter(app => app.enabled).map(app => app.name);
    const changes: { key: string; action: string }[] = [];

    for (const key of keys) {
      const pending = !isDeepStrictEqual(disk[key], stored[key]);
      const overridden = !isDeepStrictEqual(stored[key], effective[key]);
      const mismatch = key === 'apps' && (enabled.some(name => !apps.some(app => app.name === name && app.enabled && app.status === 'ready'))
        || apps.some(app => app.enabled && !enabled.includes(app.name)));
      const drift = key === 'serverPort' && Number(disk[key] || 0) !== port;

      if (!pending && !overridden && !restartKeys.includes(key) && !mismatch && !drift) { continue; }
      const action = overridden ? 'override' : key === 'serverPort' ? 'port' : startupKeys.some(k => k === key) || key === 'apps' ? 'restart' : 'reload';

      changes.push({ key: key.slice(0, 96), action });
    }

    return { state: changes.length ? 'changed' : 'aligned', changes: changes.slice(0, 100), truncated: changes.length > 100 };
  } catch {
    return { state: 'invalid', changes: [] };
  }
}

export function commandConflicts() {
  const groups = new Map<string, ReturnType<typeof catalog>>();
  const aliases = new Map(policies().commands.filter(r => r.alias).map(r => [r.id, r.alias]));

  for (const entry of catalog(undefined, undefined, true)) {
    const alias = aliases.get(entry.id);

    for (const trigger of new Set(alias ? [entry.trigger, alias] : [entry.trigger])) {
      const key = (entry.kind === '正则' ? 'regex:' : 'text:') + trigger;
      const entries = groups.get(key) ?? [];

      entries.push({ ...entry, trigger });
      groups.set(key, entries);
    }
  }
  const conflicts = [];
  let remaining = 190000;

  for (const group of groups.values()) {
    const matches = group.filter(a => group.some(b => a.app !== b.app
      && a.events?.some(e => b.events?.includes(e))
      && (!a.platforms?.length || !b.platforms?.length || a.platforms.some(p => b.platforms?.includes(p)))));

    if (!matches.length) { continue; }
    const unique = [...new Map(matches.map(entry => [entry.id, entry])).values()];
    const candidates = unique.slice(0, 24).map(({ id, app, kind }) => ({
      app: app.slice(0, 214), kind, completed: commandStats(id)?.ok ?? 0, replied: recentlyReplied(id, app)
    }));
    const row = { trigger: matches[0].trigger.slice(0, 180), candidates, truncated: candidates.length !== unique.length };

    remaining -= Buffer.byteLength(JSON.stringify(row));
    if (remaining < 0 || conflicts.length >= 100) { return { conflicts, truncated: true }; }
    conflicts.push(row);
  }

  return { conflicts, truncated: false };
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

// Only compare explicitly selected process settings. Neither credentials nor
// full environment values are persisted in workbench snapshots.
export function environmentSnapshot() {
  const settings: Record<string, string> = Object.create(null);

  for (const key of ['NODE_ENV', 'NODE_OPTIONS', 'NODE_PATH', 'PATH', 'TZ', 'LANG', 'HOME', 'BUN_ENV']) {
    if (process.env[key] !== undefined) { settings[key] = digest(process.env[key]); }
  }
  const config = getConfig();
  const packages = new Set(['alemonjs', ...normalizeAppsConfig(config.value.apps).map(app => app.name)]);
  const manifest = config.package;

  for (const name of Object.keys(manifest?.dependencies ?? {})) { packages.add(name); }
  const dependencies: Record<string, string> = Object.create(null);

  for (const name of [...packages].slice(0, 100)) {
    if (!/^(?:@[\w.-]+\/)?[\w.-]+$/.test(name) || name.includes('..') || name.length > 214) { continue; }
    try {
      const dir = resolvePackageDir(name);

      if (!dir) { throw Error(); }
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      const entry = resolvePackageEntryFromPackageJson(dir);

      dependencies[name] = digest(JSON.stringify([realpathSync(dir), pkg.version, entry && realpathSync(entry)]));
    } catch {
      dependencies[name] = 'missing';
    }
  }

  return {
    runtime: process.versions.bun ? 'Bun ' + process.versions.bun : 'Node.js ' + process.version,
    cwd: process.cwd(), executable: process.execPath, settings, dependencies, truncated: packages.size > 100
  };
}

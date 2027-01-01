import { isDeepStrictEqual } from 'node:util';
import { getConfig } from '../../common/config.js';
import { readConfigFiles } from '../../common/config-files.js';
import { listRuntimeApps } from './store.js';

export const startupKeys = ['login', 'platform', 'serverPort', 'port', 'autoPort', 'input'] as const;

function startupValues() {
  const config = getConfig().storedValue as Record<string, unknown>;

  return structuredClone(startupKeys.map(key => config[key]));
}

export function createInspection() {
  let initial: unknown[] | undefined;

  try {
    initial = startupValues();
  } catch {
    // Diagnostics must never block startup.
  }

  return () => {
    const plugins = listRuntimeApps()
      .filter(app => app.kind === 'plugin')
      .slice(0, 256)
      .map(({ name, enabled, status }) => ({ name, enabled, status }));

    try {
      const config = getConfig();
      const loaded = config.storedValue;

      if (initial && config.path) {
        const disk = readConfigFiles(config.path).data;
        const restartKeys = startupKeys.filter((key, i) => !isDeepStrictEqual(initial?.[i], disk[key]));

        return { plugins, restartKeys, configState: isDeepStrictEqual(loaded, disk) ? 'read' : 'pending' };
      }
    } catch {
      // A file can be missing or temporarily invalid during an edit.
    }

    return { plugins, restartKeys: [], configState: 'unknown' };
  };
}

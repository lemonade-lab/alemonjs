import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { getConfig } from '../../../common/config.js';
import type { Managed } from '../../../types/console-market.js';
export type { Release, Managed } from '../../../types/console-market.js';
export const managedHome = () => join(getConfig().path + '.console', 'packages');
export const manifest = () => join(managedHome(), 'installed.json');
export function installed(): Managed[] {
  if (!existsSync(manifest())) {
    return [];
  }
  const items: Managed[] = JSON.parse(readFileSync(manifest(), 'utf8'));

  if (!Array.isArray(items) || items.some(x => ![x.active, x.previous, ...(x.older ?? [])].filter(Boolean).every(v => /^release-[a-zA-Z0-9]+$/.test(v.dir)))) {
    throw Error('Invalid installed.json');
  }

  return items;
}
export function managedDir(name: string) {
  const item = installed().find(x => x.name === name);

  return item && join(managedHome(), item.active.dir);
}

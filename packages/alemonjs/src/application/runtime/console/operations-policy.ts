import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getConfig } from '../../../common/config.js';
import { runtimeScope } from '../../../common/runtime-scope.js';
import { writeAtomicFileSync } from '../../../file-storage.js';

export type UpdateRule = { name: string; locked: boolean; branch: string; hour: number };
export type CommandRule = { id: string; priority: number; alias: string; cooldown: number };
export type Traffic = {
  maintenance: boolean;
  app: string;
  platform: string;
  bot: string;
  note: string;
  start: number;
  end: number;
  exempt: boolean;
  sender: number;
  group: number;
  concurrent: number;
  duplicate: number;
  loop: boolean;
  queue: number;
  spacing: number;
  memory: number;
};
export type Alerts = {
  protectUpdates?: boolean;
  offline: number;
  errors: number;
  memory: number;
  disk: number;
  failures: number;
  backlog: number;
  reconnect: boolean;
  pause: boolean;
  webhook: string;
  bot: string;
  destination: string;
  channel: boolean;
};
export type Operations = { generation?: number; updates: UpdateRule[]; commands: CommandRule[]; backupHour: number; traffic?: Traffic; alerts?: Alerts };
const defaults = (): Operations => ({ updates: [], commands: [], backupHour: -1 });
let file = '',
  cached: Operations;

export function policies(): Operations {
  if (runtimeScope.getStore()) { return defaults(); }
  const path = getConfig().path;

  if (!path) { return defaults(); }
  const next = join(path + '.console', 'operations.json');

  if (next !== file || !cached) {
    cached = existsSync(next) ? { ...defaults(), ...JSON.parse(readFileSync(next, 'utf8')) } : defaults();
    file = next;
  }

  return cached;
}
export function savePolicy(patch: Partial<Operations>) {
  const next = { ...policies(), ...patch, generation: (policies().generation ?? 0) + 1 };

  writeAtomicFileSync(file, JSON.stringify(next), 0o600);
  cached = next;
}
export const locked = (name: string) => policies().updates.some(r => r.name === name && r.locked);

import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { managedHome } from './managed.js';
import { writeAtomicFileSync } from '../../../file-storage.js';
import { runtimeScope } from '../../../common/runtime-scope.js';
const permit = new AsyncLocalStorage<{ name: string; live: boolean }>();
const file = (name: string) => join(managedHome(), 'migration-' + createHash('sha256').update(name).digest('hex') + '.json');

export function migrationPending(name: string) {
  return !runtimeScope.getStore() && existsSync(file(name));
}
export function assertCanMount(name: string) {
  const p = permit.getStore();

  if (migrationPending(name) && !(p?.live && p.name === name)) { throw Error(name + ' 数据迁移未确认，禁止挂载'); }
}
export async function verifyMount<T>(name: string, run: () => Promise<T>) {
  const token = { name, live: true };

  try {
    return await permit.run(token, run);
  } finally {
    token.live = false;
  }
}
export function migrationJournal(name: string, phase: string, details: object = {}) {
  if (!phase) {
    rmSync(file(name), { force: true });

    return;
  }
  mkdirSync(managedHome(), { recursive: true, mode: 0o700 });
  writeAtomicFileSync(file(name), JSON.stringify({ name, time: Date.now(), phase, ...details }), 0o600);
}
export function pendingPhase(name: string) {
  if (!migrationPending(name)) { return ''; }
  try {
    return JSON.parse(readFileSync(file(name), 'utf8')).phase || '需人工检查';
  } catch {
    return '需人工检查';
  }
}

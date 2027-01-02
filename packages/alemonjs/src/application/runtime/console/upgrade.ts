import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isolatedTask } from '../isolated-task.js';
import { check } from './storage.js';
import { migrationJournal } from '../load-modules/upgrade-guard.js';

export type UpgradeContext = { name: string; from: string; to: string; operationId: string };
export type UpgradeHooks = {
  check: (ctx: UpgradeContext) => Promise<boolean>;
  backup: (ctx: UpgradeContext) => Promise<string>;
  migrate: (ctx: UpgradeContext, backup: string) => Promise<void>;
  verify: (ctx: UpgradeContext) => Promise<boolean>;
  rollback?: (ctx: UpgradeContext, backup: string) => Promise<boolean>;
};
export async function planUpgrade(dir: string, ctx: UpgradeContext, automatic: boolean, confirmed: boolean) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const spec = pkg.alemonUpgrade;
  const mode = spec?.mode ?? 'unknown';

  check(['unknown', 'code', 'compatible', 'migrate', 'irreversible'].includes(mode), '未知升级声明');
  const safe = mode === 'code' || mode === 'compatible';

  check(!automatic || safe, '数据兼容性未知或需要迁移，已阻止自动更新', 409);
  const migration = mode === 'migrate' || mode === 'irreversible';

  if (migration) { check(confirmed, '该版本需要' + (mode === 'irreversible' ? '不可逆' : '可逆') + '数据迁移，请核对备份并明确确认', 409); }
  if (spec?.prepare === true) {
    const handler = join(dir, 'alemon.prepare.mjs');

    check(existsSync(handler) && realpathSync(handler) === realpathSync(dir) + sep + 'alemon.prepare.mjs', '预加载入口无效');
    await isolatedTask({ name: ctx.name, handler, mode: 'worker', graceMs: 250, data: ctx }, AbortSignal.timeout(30000));
  }
  let hooks: UpgradeHooks;

  if (migration || spec?.preflight) {
    const file = join(dir, 'alemon.upgrade.mjs');

    check(existsSync(file) && realpathSync(file) === realpathSync(dir) + sep + 'alemon.upgrade.mjs', '升级入口无效');
    hooks = await import(pathToFileURL(file).href + '?operation=' + ctx.operationId);
    check(typeof hooks.check === 'function' && (await hooks.check(ctx)) === true, '升级预检未通过');
    if (migration) {
      check(
        [hooks.backup, hooks.migrate, hooks.verify, ...(mode === 'migrate' ? [hooks.rollback] : [])].every(f => typeof f === 'function'),
        '迁移接口不完整'
      );
    }
  }
  let mutated = false,
    backup = '';

  return {
    mode,
    migration,
    safe,
    async apply() {
      if (!migration) { return; }
      backup = await hooks.backup(ctx);
      check(typeof backup === 'string' && backup.trim().length && backup.length <= 512, '未取得有效备份标识');
      migrationJournal(ctx.name, '迁移中', { ...ctx, backup });
      mutated = true;
      await hooks.migrate(ctx, backup);
      check((await hooks.verify(ctx)) === true, '升级后数据检查未通过', 409);
      migrationJournal(ctx.name, '验证新版本', { ...ctx, backup });
    },
    async recover() {
      if (!mutated) { return true; }
      if (mode === 'migrate' && (await hooks.rollback(ctx, backup)) === true) {
        migrationJournal(ctx.name, '');

        return true;
      }

      return false;
    },
    commit() {
      if (mutated) { migrationJournal(ctx.name, ''); }
    }
  };
}

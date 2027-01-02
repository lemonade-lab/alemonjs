import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { unmanagedPackageDir } from '../load-modules/loadChild.js';
import { installed } from '../load-modules/managed.js';
import { getConfig } from '../../../common/config.js';
import { settings } from './settings.js';
import { runTool, details } from './catalog.js';
import { manage } from './packages.js';
import { locked, policies, savePolicy } from './operations-policy.js';
import { check, ConsoleError } from './storage.js';

const repository = (name: string) => {
  const root = unmanagedPackageDir(name);

  return root && existsSync(join(root, '.git')) ? realpathSync(root) : undefined;
};
const git = (dir: string, ...args: string[]) => runTool('git', ['-c', 'core.hooksPath=/dev/null', ...args], dir);

export function updateList() {
  const managed = installed();

  return settings().apps.flatMap(({ name, enabled }) => {
    const item = managed.find(r => r.name === name);

    if (!item && !repository(name)) { return []; }
    const history = [item?.previous, ...(item?.older ?? [])].filter(r => Boolean(r) && r.epoch === item?.active.epoch).map(r => r.revision);

    if (!item?.active.epoch && item?.original && item.original !== item.active.revision) { history.push(item.original); }
    const rule = policies().updates.find(r => r.name === name);

    return [
      {
        name,
        enabled,
        git: !item || !!item.localBranch,
        branch: rule?.branch || item?.localBranch || '',
        hour: rule?.hour ?? -1,
        locked: locked(name),
        current: item?.active.revision,
        mode: item?.active.mode,
        canRestore: !!item?.previous && item.previous.epoch === item.active.epoch,
        history: [...new Set(history)].filter(v => v !== item?.active.revision)
      }
    ];
  });
}
function find(name: string) {
  const entry = updateList().find(r => r.name === name);

  check(entry, '未找到受管版本或独立 Git 仓库');

  return entry;
}
export function updatePolicy({ name, branch, locked: pin, hour }) {
  find(name);
  check(
    typeof pin === 'boolean'
      && typeof branch === 'string'
      && branch.length <= 150
      && (!branch || /^[\w][\w./-]*$/.test(branch))
      && Number.isInteger(hour)
      && hour >= -1
      && hour <= 23,
    '分支或时间无效'
  );
  savePolicy({ updates: [...policies().updates.filter(r => r.name !== name), { name, branch, locked: pin, hour }] });
}
async function clean(dir: string) {
  check(dir && realpathSync(await git(dir, 'rev-parse', '--show-toplevel')) === dir, '需要独立 Git 仓库');
  check(!(await git(dir, 'status', '--porcelain', '--untracked-files=normal')), '仓库有未提交修改，已停止更新', 409);
}
export async function inspectUpdate(name: string, chosen?: string) {
  const row = find(name);
  const old = installed().find(r => r.name === name);

  if (!row.git) {
    const { versions } = await details(old.id);

    return { ...row, head: undefined, versions, branches: [], commits: [] };
  }
  const dir = repository(name);

  await clean(dir);
  const head = await git(dir, 'rev-parse', 'HEAD');
  const local = await git(dir, 'branch', '--show-current');
  const refs = (await git(dir, 'ls-remote', '--heads', 'origin')).split('\n').map(l => l.split(/\s+/));
  const branches = refs.map(r => r[1]?.replace(/^refs\/heads\//, '')).filter(Boolean);
  const branch = chosen || row.branch || local;

  if (!branches.includes(branch) && !chosen) { return { ...row, head, current: row.current || head, local, branch: '', branches, versions: [] as string[], commits: [] as string[], diff: '' }; }
  check(branches.includes(branch), '请选择 origin 中存在的分支');
  const remote = refs.find(r => r[1] === 'refs/heads/' + branch)[0];

  await git(dir, 'fetch', '--no-write-fetch-head', '--no-tags', '--refmap=', 'origin', 'refs/heads/' + branch);
  const current = row.current || head;
  const versions = (await git(dir, 'rev-list', '--max-count=50', remote)).split('\n');
  const commits = (await git(dir, 'log', '--max-count=30', '--format=%h %s', current + '..' + remote))
    .split('\n')
    .filter(Boolean)
    .map(s => s.slice(0, 200));
  const diff = await git(dir, 'diff', '--shortstat', current, remote);

  return { ...row, local, head, current, branch, branches, versions, commits, diff };
}
export async function updateOne(
  input: { name: string; branch?: string; version?: string; rollback?: boolean; confirmMigration?: boolean },
  automatic = false,
  config = settings()
) {
  check(getConfig().value.apps === getConfig().storedValue.apps, '插件列表被启动参数覆盖');
  check(settings().raw === config.raw, '配置已变化，请刷新重试', 409);
  const { name, version } = input;
  const row = find(name);

  check(row.enabled && !row.locked, '插件已锁定或停用', 409);
  const old = installed().find(r => r.name === name);

  if (input.rollback && row.git && version && old?.original === version) {
    check(!old.active.epoch, '禁止跨数据迁移回退原始版本', 409);
    check(row.history.includes(version), '版本已变化', 409);
    const dir = repository(name);

    await clean(dir);
    const head = await git(dir, 'rev-parse', 'HEAD');

    await localUpdate(name, old.localBranch, head, version, true, config);

    return '已回退至原始提交';
  }
  if (input.rollback) {
    check(row.history.includes(version), '回退目标已变化', 409);
    if (row.git) { await clean(repository(name)); }
    await manage({ id: old.id, operation: 'rollback', version }, config);

    return '已回退';
  }
  const info = await inspectUpdate(name, input.branch);
  const revision = version || info.versions[0];

  check(revision && info.versions.includes(revision), '版本已变化，请重新检查', 409);
  if (revision === info.current) { return '已是目标版本'; }
  if (row.git) {
    const dir = repository(name);

    if (automatic || old?.active.epoch) { check((await git(dir, 'merge-base', info.current, revision)) === info.current, '自动更新及迁移后的 Git 更新仅允许快进', 409); }
    await localUpdate(name, info.branch, info.head, revision, !!old, config, automatic, input.confirmMigration);
  } else { await manage({ id: old.id, operation: 'update', version: revision, source: old.source, automatic, confirmMigration: input.confirmMigration }, config); }

  return '已切换并重载';
}
export async function updateBatch(items: Parameters<typeof updateOne>[0][], automatic = false, config = settings()) {
  check(
    Array.isArray(items)
      && items.length > 0
      && items.length <= 100
      && items.every(i => i && typeof i.name === 'string' && i.name.length <= 214 && /^[a-zA-Z0-9@._/-]+$/.test(i.name))
      && new Set(items.map(i => i.name)).size === items.length,
    '请选择不重复的插件'
  );
  const results = [];

  for (const item of items) {
    config.authorize?.();
    try {
      results.push({ name: item.name, result: await updateOne(item, automatic, config), ok: true });
    } catch (e) {
      results.push({ name: item.name, result: e instanceof ConsoleError ? e.message : '检查 Git、依赖或启动日志', ok: false });
    }
  }

  return results;
}

async function localUpdate(
  name: string,
  branch: string,
  head: string,
  revision: string,
  managed: boolean,
  config: ReturnType<typeof settings>,
  automatic = false,
  confirmMigration = false
) {
  const dir = repository(name);
  const verify = async () => {
    await clean(dir);
    check((await git(dir, 'rev-parse', 'HEAD')) === head, '准备期间仓库发生变化，已取消切换', 409);
  };

  await manage({ id: 'git:' + name, operation: managed ? 'update' : 'install', version: revision, automatic, confirmMigration }, config, {
    name,
    branch,
    original: head,
    verify,
    stage: async dest => {
      await verify();
      await git(dest, 'init', '-q');
      await git(dest, 'fetch', '--depth=1', '--no-tags', dir, revision);
      await git(dest, 'checkout', '--detach', 'FETCH_HEAD');
    }
  });
}

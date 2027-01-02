import { failureStreaks } from './metrics.js';
import { hasActiveHandlers } from './traffic.js';
import { beginHandover } from '../handover.js';
import { planUpgrade } from './upgrade.js';
import { startObservation } from './observation.js';
import { migrationPending, verifyMount } from '../load-modules/upgrade-guard.js';
import { locked } from './operations-policy.js';
import { recordLog } from '../../../common/recent-logs.js';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, basename, sep } from 'node:path';
import { installed, manifest, managedHome, type Managed, type Release } from '../load-modules/managed.js';
import { DisposalPendingError, resolvePackageDir, resolvePackageEntryFromPackageJson, reloadAppPackage, unloadAppPackage } from '../load-modules/loadChild.js';
import { getChildrenApp, getRuntimeApp } from '../store.js';
import { isValidPackageName } from '../http/routers/utils.js';
import { details, gitSource, runTool, type Listing } from './catalog.js';
import { changeManagedApp, settings } from './settings.js';
import { atomic, check, ConsoleError } from './storage.js';

const require = createRequire(import.meta.url);
const historyFile = () => join(managedHome(), 'operations.json');
let stage = '';
let operationId = '';
let target = '';

function runningRelease(item: Managed) {
  const app = getRuntimeApp(item.name);

  if (app?.status !== 'ready' || !app.mainPath) { return; }
  try {
    const entry = realpathSync(app.mainPath);

    return [item.active, item.previous].find(r => r && entry.startsWith(realpathSync(releaseDir(r)) + sep));
  } catch {
    return undefined;
  }
}

function history() {
  return existsSync(historyFile()) ? JSON.parse(readFileSync(historyFile(), 'utf8')) : [];
}
export function packageStatus() {
  return {
    stage,
    operationId,
    target,
    installed: installed()
      .filter(item => !item.localBranch)
      .map(item => ({
        ...item,
        runningVersion: runningRelease(item)?.version,
        runtimeStatus: getRuntimeApp(item.name)?.status,
        checked: getRuntimeApp(item.name)?.status === 'ready' && typeof getChildrenApp(item.name)?.cycle?.onHealthCheck === 'function'
      })),
    history: history()
  };
}
function save(items: Managed[]) {
  atomic(manifest(), JSON.stringify(items, null, 2));
}
export function safeRollback(name: string) {
  const items = installed(),
    item = items.find(v => v.name === name);

  check(
    item?.previous && !locked(name) && !migrationPending(name) && item.active.epoch === item.previous.epoch && existsSync(releaseDir(item.previous)),
    '无法安全回退',
    409
  );
  const previous = item.previous;

  item.previous = item.active;
  item.active = previous;
  save(items);
}
function releaseDir(r: Release) {
  return join(managedHome(), r.dir);
}
function validateName(name: string) {
  check(
    typeof name === 'string'
      && name.length <= 214
      && isValidPackageName(name)
      && !['main', 'alemonjs', 'apps', 'processor', 'constructor', 'prototype', 'disabled_selects'].includes(name),
    '不支持此插件名称'
  );
}
async function prepare(item: Listing, version: string, dir: string, old?: Managed, automatic = false) {
  stage = '下载指定版本';
  const git = item.installMode === 'git';

  if (git) {
    const { url } = gitSource(item);

    await runTool('git', ['init', '-q'], dir);
    await runTool('git', ['fetch', '--depth=1', url, /^[a-f0-9]{40}$/.test(version) ? version : 'refs/tags/' + version], dir);
    await runTool('git', ['checkout', '--detach', 'FETCH_HEAD'], dir);
  } else {
    const archive = await runTool(
      'npm',
      ['pack', item.packageName + '@' + version, '--ignore-scripts', '--silent', '--registry=https://registry.npmjs.org'],
      dir
    );

    check(/^[\w.+-]+\.tgz$/.test(archive), '下载包名异常');
    await runTool('tar', ['-xzf', archive, '--strip-components=1'], dir);
    rmSync(join(dir, archive));
  }

  return prepareDirectory(version, dir, git, old, item.packageName, automatic);
}
export async function prepareDirectory(version: string, dir: string, git: boolean, old?: Pick<Managed, 'name'>, expectedName?: string, automatic = false) {
  stage = '检查插件入口和框架版本';
  const file = join(dir, 'package.json');

  check(existsSync(file) && realpathSync(file) === realpathSync(dir) + sep + 'package.json', '仓库根目录缺少有效 package.json');
  const original = readFileSync(file, 'utf8');
  const pkg = JSON.parse(original);

  validateName(pkg.name);
  check(!automatic || ['code', 'compatible'].includes(pkg.alemonUpgrade?.mode), '未声明兼容性或需要迁移，自动更新已在安装依赖前停止', 409);
  check(!old || old.name === pkg.name, '更新版本的包名不同');
  check(git || (pkg.name === expectedName && pkg.version === version), '包名或版本与市场不一致');
  if (!old) {
    check(
      !resolvePackageDir(pkg.name) && !settings().apps.some(x => x.name === pkg.name) && getRuntimeApp(pkg.name)?.status !== 'ready',
      '已存在同名插件，请通过原安装方式管理'
    );
  }
  const range = pkg.peerDependencies?.alemonjs || pkg.dependencies?.alemonjs;

  if (range) {
    check(require('semver').satisfies(require('alemonjs/package').version, range), '当前框架不满足插件要求 ' + range);
  }
  const entry = resolvePackageEntryFromPackageJson(dir);

  check(entry?.startsWith(dir + sep), '插件入口无效');
  const build = git && !existsSync(entry) && pkg.scripts?.build;

  stage = '安装依赖';
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    if (pkg[section]) {
      delete pkg[section].alemonjs;
    }
  }
  check(!existsSync(join(dir, 'node_modules')), '仓库不能包含预装依赖');
  writeFileSync(file, JSON.stringify(pkg));
  try {
    await runTool(
      'npm',
      ['install', '--ignore-scripts', '--legacy-peer-deps', '--no-package-lock', '--no-workspaces', build ? '--include=dev' : '--omit=dev'],
      dir
    );
    if (build) {
      stage = '构建插件';
      await runTool('npm', ['run', '--ignore-scripts', 'build'], dir);
    }
  } finally {
    atomic(file, original);
  }
  check(existsSync(entry) && realpathSync(entry).startsWith(realpathSync(dir) + sep), '找不到可加载的插件入口');

  if (/\.[cm]?js$/.test(entry)) { await runTool(process.execPath, ['--check', entry], dir); }

  return { name: pkg.name, active: { dir: basename(dir), version: String(pkg.version || version), revision: version, time: Date.now() } };
}

export async function manage(
  input: { operation: string; id: string; version?: string; source?: string; removeConfig?: boolean; automatic?: boolean; confirmMigration?: boolean },
  config: ReturnType<typeof settings>,
  local?: { name: string; branch: string; original: string; verify: () => Promise<void>; stage: (dir: string) => Promise<void> }
) {
  config.authorize?.();
  const { operation, id, version } = input;

  check(typeof id === 'string' && ['install', 'update', 'rollback', 'uninstall'].includes(operation), '无效操作');
  check(typeof version === 'string' || version === undefined, '无效版本');
  const before = installed(),
    old = before.find(x => x.id === id);

  check(operation === 'install' ? !old : !!old, '安装状态已变化，请刷新', 409);
  if (old && operation !== 'uninstall') { check(!locked(old.name), '插件版本已锁定', 409); }
  if (old?.localBranch) { check(local || operation === 'rollback', '请在更新中心操作 Git 插件'); }
  if (local) { check(!locked(local.name) && (!old || old.name === local.name), '版本锁定或插件不匹配', 409); }
  if (old?.active.epoch && operation === 'update') {
    check(
      old.original !== version && ![old.previous, ...(old.older ?? [])].some(r => Boolean(r) && r.revision === version && r.epoch !== old.active.epoch),
      '禁止重新安装迁移前的历史版本',
      409
    );
  }
  const other = before.filter(x => x !== old);
  const priorName = old?.name || local?.name;
  const wasReady = priorName && getRuntimeApp(priorName)?.status === 'ready';

  if (old && operation !== 'uninstall') {
    check(
      config.apps.some(app => app.name === old.name && app.enabled),
      '请先在应用管理中启用插件，以便验证版本切换'
    );
  }
  let dir = '',
    changed = false,
    keep = false;
  let next: Managed;
  let outcome = '失败';
  let finish: (ok: boolean) => void;
  let plan: Awaited<ReturnType<typeof planUpgrade>>;
  let detached = false;

  if (priorName) { check(!migrationPending(priorName), '数据迁移未确认，需人工检查', 409); }
  operationId = randomUUID();
  target = [old?.name || id, operation === 'rollback' ? old?.previous?.revision : version].filter(Boolean).join(' → ');

  try {
    if (operation === 'uninstall') {
      stage = '停用并移除插件';
      await unloadAppPackage(old.name);
      changed = true;
      config.authorize?.();
      save(other);
      changeManagedApp(config, old.name, false, input.removeConfig === true);
    } else {
      if (operation === 'rollback') {
        const releases = [old.previous, ...(old.older ?? [])].filter(Boolean);
        const selected = version ? releases.find(r => r.revision === version) : old.previous;

        check(selected && existsSync(releaseDir(selected)), '没有可回退版本');
        check(selected.epoch === old.active.epoch, '禁止跨数据迁移回退代码', 409);
        next = { ...old, active: selected, previous: old.active, older: releases.filter(r => r !== selected) };
      } else if (local) {
        mkdirSync(managedHome(), { recursive: true, mode: 0o700 });
        dir = mkdtempSync(join(managedHome(), 'release-'));
        stage = '准备 Git 版本';
        await local.stage(dir);
        next = {
          id,
          source: 'git',
          original: old?.original || local.original,
          localBranch: local.branch,
          ...(await prepareDirectory(version, dir, true, local, undefined, input.automatic === true)),
          previous: old?.active
        };
      } else {
        stage = '核对官网来源';
        const { item, versions } = await details(id);
        const source = item.installMode === 'git' ? item.repositoryUrl : item.packageName;

        check(input.source === source && (!old || source === old.source) && versions.includes(version), '来源或版本已变化，请重新查看详情');
        check(version !== old?.active.revision, '已经是此版本');
        mkdirSync(managedHome(), { recursive: true, mode: 0o700 });
        dir = mkdtempSync(join(managedHome(), 'release-'));
        next = { id, source, ...(await prepare(item, version, dir, old, input.automatic === true)), previous: old?.active };
      }
      if (operation === 'update') { next.older = [old.previous, ...(old.older ?? [])].filter(Boolean).slice(0, 3); }
      if (local) { await local.verify(); }
      check(settings().raw === config.raw, '配置已变化，请刷新重试', 409);
      if (priorName && operation !== 'rollback') {
        stage = '检查数据兼容性';
        plan = await planUpgrade(
          dir,
          { name: next.name, from: old?.active.revision || local?.original || '', to: next.active.revision, operationId },
          input.automatic === true,
          input.confirmMigration === true
        );
        next.active.mode = plan.mode;
        next.active.epoch = plan.migration ? operationId : old?.active.epoch;
      }
      config.authorize?.();
      finish = beginHandover(next.name, getChildrenApp(next.name)?.cycle?.bufferCommands ?? []);
      if (plan?.migration) {
        stage = '备份、迁移和数据验证';
        check(!hasActiveHandlers(next.name), '插件仍有请求执行中，请先维护并等待完成', 409);
        await unloadAppPackage(next.name);
        detached = true;
        check(!hasActiveHandlers(next.name), '插件有未结束的请求，已停止迁移', 409);
        config.authorize?.();
        await plan.apply();
      }
      if (local) { await local.verify(); }
      check(settings().raw === config.raw, '准备期间配置已变化', 409);
      config.authorize?.();
      stage = '加载并验证插件';
      save([...other, next]);
      changed = true;
      await verifyMount(next.name, () => reloadAppPackage(next.name));
      config.authorize?.();
      check(runningRelease(next) === next.active, '运行版本验证失败', 500);
      if (!old && !local) {
        changeManagedApp(config, next.name, true);
      }
    }
    plan?.commit();
    if (next) { failureStreaks.delete(next.name); }
    if (plan) { startObservation(next.name, next.active.revision, old?.active.revision ?? local?.original, plan.safe); }
    keep = true;
    outcome = '成功';
    const obsolete
      = operation === 'uninstall'
        ? [old.active, old.previous, ...(old.older ?? [])]
        : operation === 'update'
        ? [old.previous, ...(old.older ?? [])].filter(Boolean).slice(3)
        : [];

    for (const r of obsolete) {
      if (r) {
        try {
          rmSync(releaseDir(r), { recursive: true, force: true });
        } catch {
          outcome = '成功，旧目录待清理';
        }
      }
    }
  } catch (error) {
    if (changed || detached) {
      try {
        if (detached) {
          keep = true;
          if (error instanceof DisposalPendingError) { throw error; }
          if (changed) { await unloadAppPackage(next.name); }
          save(before);
          check(await plan.recover(), '数据无法自动恢复，已隔离插件', 409);
          keep = false;
        }
        if (!detached) { save(before); }
        if (error instanceof DisposalPendingError) { throw error; }
        if (wasReady) {
          await reloadAppPackage(priorName);
          check(!old || runningRelease(old) === old.active, '旧版本未就绪', 500);
          outcome = '失败，已恢复旧版';
        } else if (next) {
          await unloadAppPackage(next.name);
        }
      } catch (recoveryError) {
        keep = true;
        if (recoveryError instanceof DisposalPendingError) {
          outcome = recoveryError.message;
          throw new ConsoleError(outcome, 409);
        }
        outcome = '恢复失败，请人工处理';
        throw new ConsoleError('恢复失败，请检查应用管理和安装目录', 500);
      }
    }
    if (error instanceof ConsoleError) {
      throw error;
    }
    throw new ConsoleError(stage + '失败，未切换版本。请检查 Git、npm、网络及插件入口', 500);
  } finally {
    finish?.(getRuntimeApp(next?.name || priorName)?.status === 'ready');
    const phase = stage;
    const recordId = operationId;

    recordLog(keep && outcome.startsWith('成功') ? 'info' : 'error', [operation, phase, outcome], next?.name || old?.name || id, recordId);

    operationId = '';
    target = '';

    stage = '';
    if (dir && !keep) {
      rmSync(dir, { recursive: true, force: true });
    }
    atomic(
      historyFile(),
      JSON.stringify(
        [
          {
            operationId: recordId,
            time: Date.now(),
            id,
            name: next?.name || old?.name || id,
            version: next?.active.version || version || old?.active.version,
            operation,
            outcome,
            phase
          },
          ...history()
        ].slice(0, 100)
      )
    );
  }
}

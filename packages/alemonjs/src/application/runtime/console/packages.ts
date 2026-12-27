import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { join, basename, sep } from 'node:path';
import { installed, manifest, managedHome, type Managed, type Release } from '../load-modules/managed.js';
import { resolvePackageDir, resolvePackageEntryFromPackageJson, reloadAppPackage, unloadAppPackage } from '../load-modules/loadChild.js';
import { getRuntimeApp } from '../store.js';
import { isValidPackageName } from '../http/routers/utils.js';
import { details, gitSource, runTool, type Listing } from './catalog.js';
import { changeManagedApp, settings } from './settings.js';
import { atomic, check, ConsoleError } from './storage.js';

const require = createRequire(import.meta.url);
const historyFile = () => join(managedHome(), 'operations.json');
let stage = '';

function history() {
  return existsSync(historyFile()) ? JSON.parse(readFileSync(historyFile(), 'utf8')) : [];
}
export function packageStatus() {
  return { stage, installed: installed(), history: history() };
}
function save(items: Managed[]) {
  atomic(manifest(), JSON.stringify(items, null, 2));
}
function releaseDir(r: Release) {
  return join(managedHome(), r.dir);
}
function validateName(name: string) {
  check(
    typeof name === 'string' &&
      name.length <= 214 &&
      isValidPackageName(name) &&
      !['main', 'alemonjs', 'apps', 'processor', 'constructor', 'prototype', 'disabled_selects'].includes(name),
    '不支持此插件名称'
  );
}
async function prepare(item: Listing, version: string, dir: string, old?: Managed) {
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
  stage = '检查插件入口和框架版本';
  const file = join(dir, 'package.json');

  check(existsSync(file) && realpathSync(file) === realpathSync(dir) + sep + 'package.json', '仓库根目录缺少有效 package.json');
  const original = readFileSync(file, 'utf8');
  const pkg = JSON.parse(original);

  validateName(pkg.name);
  check(!old || old.name === pkg.name, '更新版本的包名不同');
  check(git || (pkg.name === item.packageName && pkg.version === version), '包名或版本与市场不一致');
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

  return { name: pkg.name, active: { dir: basename(dir), version: String(pkg.version || version), revision: version, time: Date.now() } };
}

export async function manage(
  input: { operation: string; id: string; version?: string; source?: string; removeConfig?: boolean },
  config: ReturnType<typeof settings>
) {
  const { operation, id, version } = input;

  check(typeof id === 'string' && ['install', 'update', 'rollback', 'uninstall'].includes(operation), '无效操作');
  check(typeof version === 'string' || version === undefined, '无效版本');
  const before = installed(),
    old = before.find(x => x.id === id);

  check(operation === 'install' ? !old : !!old, '安装状态已变化，请刷新', 409);
  const other = before.filter(x => x !== old);
  const wasReady = old && getRuntimeApp(old.name)?.status === 'ready';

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

  try {
    if (operation === 'uninstall') {
      stage = '停用并移除插件';
      await unloadAppPackage(old.name);
      changed = true;
      save(other);
      changeManagedApp(config, old.name, false, input.removeConfig === true);
    } else {
      if (operation === 'rollback') {
        check(old.previous && existsSync(releaseDir(old.previous)), '没有可回退版本');
        next = { ...old, active: old.previous, previous: old.active };
      } else {
        stage = '核对官网来源';
        const { item, versions } = await details(id);
        const source = item.installMode === 'git' ? item.repositoryUrl : item.packageName;

        check(input.source === source && (!old || source === old.source) && versions.includes(version), '来源或版本已变化，请重新查看详情');
        check(version !== old?.active.revision, '已经是此版本');
        mkdirSync(managedHome(), { recursive: true, mode: 0o700 });
        dir = mkdtempSync(join(managedHome(), 'release-'));
        next = { id, source, ...(await prepare(item, version, dir, old)), previous: old?.active };
      }
      check(settings().raw === config.raw, '配置已变化，请刷新重试', 409);
      stage = '加载并验证插件';
      save([...other, next]);
      changed = true;
      await reloadAppPackage(next.name);
      if (!old) {
        changeManagedApp(config, next.name, true);
      }
    }
    keep = true;
    outcome = '成功';
    const obsolete = operation === 'uninstall' ? [old.active, old.previous] : operation === 'update' ? [old.previous] : [];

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
    if (changed) {
      try {
        save(before);
        if (wasReady) {
          await reloadAppPackage(old.name);
        } else if (next) {
          await unloadAppPackage(next.name);
        }
      } catch {
        keep = true;
        throw new ConsoleError('恢复失败，请检查应用管理和安装目录', 500);
      }
    }
    if (error instanceof ConsoleError) {
      throw error;
    }
    throw new ConsoleError(stage + '失败，未切换版本。请检查 Git、npm、网络及插件入口', 500);
  } finally {
    const phase = stage;

    stage = '';
    if (dir && !keep) {
      rmSync(dir, { recursive: true, force: true });
    }
    atomic(
      historyFile(),
      JSON.stringify(
        [
          {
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

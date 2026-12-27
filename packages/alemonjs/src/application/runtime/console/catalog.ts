import { devNull } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isValidPackageName } from '../http/routers/utils.js';
import { check, ConsoleError } from './storage.js';

import type { Listing } from '../../../types/console-market.js';
export type { Listing } from '../../../types/console-market.js';
const base = 'https://open.alemonjs.com/api/v2/resources';
let cache: { items: Listing[]; expires: number };

export async function runTool(tool: string, args: string[], cwd?: string) {
  const { stdout } = await promisify(execFile)(tool, args, {
    cwd,
    timeout: cwd ? 180000 : 18000,
    maxBuffer: 4194304,
    // Resolve public marketplace repositories without per-user Git URL rewrites.
    env: {
      ...process.env,
      ...(tool === 'git' ? { GIT_CONFIG_GLOBAL: devNull } : {}),
      GIT_TERMINAL_PROMPT: '0',
      npm_config_audit: 'false',
      npm_config_fund: 'false'
    }
  });

  return stdout.trim();
}
async function json(url: string) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(12000) });

    if (r.ok) {
      return await r.json();
    }
  } catch {}
  throw new ConsoleError('资源服务暂不可用，请稍后重试', 502);
}
export async function catalogItems(refresh = false) {
  if (!refresh && cache?.expires > Date.now()) {
    return cache.items;
  }
  const items: Listing[] = [];
  const types = await json('https://open.alemonjs.com/api/v2/resource-subtypes?type=js-plugin').catch(() => null);
  const labels = new Map<string, string>((types?.data ?? []).map(x => [x.id, x.name]));

  for (let page = 1; page <= 20; page++) {
    const result = await json(base + '?type=js-plugin&pageSize=100&page=' + page);

    check(Array.isArray(result.data), '市场返回异常');
    for (const x of result.data) {
      if (x.type !== 'js-plugin' || !['npm', 'git'].includes(x.installMode)) {
        continue;
      }
      if (x.installMode === 'npm' && !isValidPackageName(x.packageName || '')) {
        continue;
      }
      items.push({
        id: x.id,
        name: x.name,
        description: x.description || '',
        ownerLogin: x.ownerLogin,
        subtype: labels.get(x.subtype) || x.subtype || '其他',
        repositoryUrl: /^https:\/\//.test(x.repositoryUrl) ? x.repositoryUrl : '',
        installMode: x.installMode,
        packageName: x.packageName
      });
    }
    if (result.data.length < 100 || result.total <= page * 100) {
      break;
    }
  }
  cache = { items, expires: Date.now() + 300000 };

  return items;
}
export function gitSource(item: Listing) {
  const match = /^(https:\/\/(?:github\.com|gitee\.com)\/[\w.-]+\/[\w.-]+)(?:\/tree\/([\w.-]+))?\/?$/.exec(item.repositoryUrl);

  check(match, '仅支持 GitHub 或 Gitee 仓库及单层分支');

  return { url: match[1], branch: match[2] };
}
export async function details(id: string) {
  const item = (await catalogItems()).find(x => x.id === id);

  check(item, '应用不在官网市场');
  const doc = await json(base + '/' + encodeURIComponent(id));
  let versions: string[] = [];
  let warning = '';

  try {
    if (item.installMode === 'npm') {
      const pkg = await json('https://registry.npmjs.org/' + encodeURIComponent(item.packageName));

      versions = [...new Set<string>([pkg['dist-tags'].latest, ...Object.keys(pkg.versions).reverse()])].filter(v => /^\d+\.\d+\.\d+[a-zA-Z0-9.+-]*$/.test(v));
    } else {
      const { url, branch } = gitSource(item);
      const refs = await runTool('git', ['ls-remote', url, branch ? 'refs/heads/' + branch : 'HEAD', 'refs/tags/*']);
      const lines = refs.split('\n').map(x => x.split(/\s+/));
      const head = lines.find(x => x[1] === (branch ? 'refs/heads/' + branch : 'HEAD'))?.[0];

      versions = [
        head,
        ...lines
          .filter(x => x[1]?.startsWith('refs/tags/') && !x[1].endsWith('^{}'))
          .map(x => x[1].slice(10))
          .reverse()
      ].filter(v => /^[\w][\w.+-]{0,99}$/.test(v || ''));
    }
  } catch {
    warning = '未能获取版本，请检查机器人到仓库的网络连接及 Git 环境';
  }

  return { item, versions, warning, markdown: String(doc.data?.markdown ?? '').slice(0, 50000) };
}

import { randomUUID, randomBytes } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { atomic, home, hash, check } from './storage.js';
import { listRuntimeApps, getRuntimeAppKoaRouters } from '../store.js';

export type PanelPermission = { label: string; group?: string };
export const declarations = new WeakMap<object, Map<string, PanelPermission>>();
type Access = { app: string; actions: string[] };
type Role = { id: string; name: string; access: Access[] };
type Account = { id: string; name: string; role: string; enabled: boolean; salt: string; digest: string };
type File = { roles: Role[]; accounts: Account[] };
const path = () => join(home(), 'roles.json');

export function directory(): File {
  const data = existsSync(path()) ? JSON.parse(readFileSync(path(), 'utf8')) : { roles: [], accounts: [] };

  check(Array.isArray(data.roles) && Array.isArray(data.accounts), '角色文件异常', 409);

  return data;
}
export function catalog() {
  return listRuntimeApps()
    .filter(a => a.kind === 'plugin' && a.enabled && a.status === 'ready')
    .flatMap(a => {
      const routers = getRuntimeAppKoaRouters(a.name, true).filter(r => declarations.has(r));

      if (!routers.length) { return []; }
      const entries = new Map(routers.flatMap(r => [...declarations.get(r)]));

      return [
        {
          name: a.name,
          title: a.capabilities.panelTitle || a.name,
          web: !!a.capabilities.web,
          permissions: [...entries].map(([id, item]) => ({ id, label: item.label, group: item.group || '操作' }))
        }
      ];
    });
}
export function roleView() {
  const data = directory();

  return {
    revision: hash(JSON.stringify(data)),
    roles: data.roles,
    accounts: data.accounts.map(({ id, name, role, enabled }) => ({ id, name, role, enabled })),
    apps: catalog()
  };
}
export async function edit(input: Record<string, unknown>, derive: (pw: string, salt: string) => Promise<Buffer>, authorize: () => void) {
  const { op, id, name, role, enabled, password, access, revision } = input;
  const db = directory();
  const current = () => check(revision === hash(JSON.stringify(directory())), '权限配置已更新，请刷新', 409);

  current();
  const previous = db.roles.find(r => r.id === id);
  const account = db.accounts.find(a => a.id === id);

  if (op === 'deleteRole') {
    check(previous && !db.accounts.some(a => a.role === id), '请先转移该角色下的成员', 409);
    db.roles = db.roles.filter(r => r !== previous);
  } else if (op === 'deleteAccount') {
    check(account, '成员不存在');
    db.accounts = db.accounts.filter(a => a !== account);
  } else {
    check(typeof name === 'string' && name.trim() === name && name.length > 0 && name.length <= 48, '名称应为 1 至 48 字');
    if (op === 'role') {
      check((!id || previous) && !db.roles.some(r => r.name === name && r !== previous), '角色不存在或名称重复');
      check(Array.isArray(access) && access.length <= 256, '无效应用列表');
      const apps = catalog();
      const seen = new Set<string>();
      const grants = access.map(entry => {
        check(entry && typeof entry.app === 'string' && !seen.has(entry.app) && Array.isArray(entry.actions), '无效应用授权');
        seen.add(entry.app);
        const app = apps.find(a => a.name === entry.app);
        const old = previous?.access.find(a => a.app === entry.app);

        check(app || old, '应用未声明权限');
        const actions: string[] = entry.actions;

        check(
          actions.every(x => typeof x === 'string' && (app?.permissions.some(p => p.id === x) || old?.actions.includes(x))),
          '存在未声明的权限'
        );

        return { app: entry.app, actions: [...new Set(actions)] };
      });
      const value = { name, access: grants, id: previous?.id || randomUUID() };

      if (previous) { Object.assign(previous, value); } else { db.roles.push(value); }
    } else {
      check(
        op === 'account' && (!id || account) && typeof role === 'string' && db.roles.some(r => r.id === role) && typeof enabled === 'boolean',
        '无效成员或角色'
      );
      check(!db.accounts.some(a => a !== account && a.name === name), '成员账号重复');
      let salt = account?.salt,
        digest = account?.digest;

      if (password || !account) {
        check(typeof password === 'string' && password.trim().length >= 8 && password.length <= 128, '密码应为 8 至 128 字符');
        salt = randomBytes(16).toString('hex');
        digest = (await derive(password, salt)).toString('hex');
      }
      const value = { id: account?.id || randomUUID(), name, role, enabled, salt, digest };

      if (account) { Object.assign(account, value); } else { db.accounts.push(value); }
    }
  }
  authorize();
  current();
  atomic(path(), JSON.stringify(db, null, 2));

  return roleView();
}

import { Task } from './shared';
import { useState } from 'preact/hooks';

import type { Role, Data } from './Roles';
import './grants.scss';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
export default function RoleGrants({ data, draft, edit }: { data: Data; draft: Role; edit: (role: Role) => void }) {
  const [query, filter] = useState('');
  const apps = [...data.apps];
  for (const grant of draft.access) if (!apps.some(a => a.name === grant.app)) apps.push({ name: grant.app, title: grant.app + '（未加载）', permissions: [] });
  function change(app: string, actions?: string[]) {
    const access = draft.access.filter(x => x.app !== app);
    if (actions) access.push({ app, actions });
    edit({ ...draft, access });
  }
  const needle = query.trim().toLowerCase();
  const groups = apps.flatMap(a => {
    const access = draft.access.find(x => x.app === a.name);
    const actions = access?.actions ?? [];
    const known = new Set(a.permissions.map(p => p.id));
    const all = [...a.permissions, ...actions.filter(id => !known.has(id)).map(id => ({ id, label: id, group: '已失效，可取消' }))];
    const matchesApp = [a.name, a.title].join(' ').toLowerCase().includes(needle);
    const visible = matchesApp ? all : all.filter(p => [p.id, p.label, p.group].join(' ').toLowerCase().includes(needle));
    const grantable = visible.filter(p => known.has(p.id)).map(p => p.id);
    return matchesApp || visible.length ? [{ a, access, actions, visible, grantable }] : [];
  });
  return (
    <>
      <p>授权应用后可访问基础只读接口。额外操作需逐项选择，新增操作默认关闭。</p>
      <Input type='search' aria-label='搜索应用和操作' placeholder='搜索应用、分组或操作' value={query} onInput={e => filter(e.currentTarget.value)} />
      {!apps.length && <p>暂无声明权限的应用，请先启用支持权限管理的插件。</p>}
      {apps.length > 0 && !groups.length && <p role='status'>没有匹配的应用或操作</p>}
      <div className='data-list'>
        {groups.map(({ a, access, actions, visible, grantable }) => {
          return (
            <div key={a.name} className='roleApp' data-authorized={!!access}>
              <label>
                <input type='checkbox' checked={!!access} onChange={() => change(a.name, access ? undefined : [])} />
                <b>{a.title}</b>
                <small>{access ? actions.length + ' 项操作' : '未授权'}</small>
              </label>
              <small>{a.name}</small>
              <Task title='操作权限' disabled={!access}>
                <b>{a.title}</b>
                <div className='actions'>
                  <Button disabled={!grantable.some(id => !actions.includes(id))} onClick={() => change(a.name, [...new Set([...actions, ...grantable])])}>
                    {needle ? '选择匹配操作' : '选择全部操作'}
                  </Button>
                  <Button
                    disabled={!actions.some(id => visible.some(p => p.id === id))}
                    onClick={() =>
                      change(
                        a.name,
                        actions.filter(id => !visible.some(p => p.id === id))
                      )
                    }
                  >
                    {needle ? '清除匹配操作' : '仅基础访问'}
                  </Button>
                </div>
                <div className='data-list'>
                  {[...new Set(visible.map(p => p.group))].map(group => (
                    <section key={group}>
                      <strong>
                        {group}
                        <small>
                          {visible.filter(p => p.group === group && actions.includes(p.id)).length} / {visible.filter(p => p.group === group).length}
                        </small>
                      </strong>
                      {visible
                        .filter(p => p.group === group)
                        .map(p => (
                          <label key={p.id} title={p.id}>
                            <input
                              type='checkbox'
                              checked={actions.includes(p.id)}
                              onChange={() => change(a.name, actions.includes(p.id) ? actions.filter(x => x !== p.id) : [...actions, p.id])}
                            />
                            {p.label}
                          </label>
                        ))}
                    </section>
                  ))}
                </div>
              </Task>
            </div>
          );
        })}
      </div>
    </>
  );
}

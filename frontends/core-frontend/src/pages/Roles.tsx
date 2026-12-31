import { useState, useEffect } from 'preact/hooks';
import { ShieldCheck, Users, Plus, ChevronDown } from 'lucide-preact';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card } from '@/components/ui/card';
import { useConfirm } from '@/components/ui/alert-dialog';
import { admin } from '@/api/console';
import { useConsole, Dialog } from './shared';
import { useDraft } from './drafts';
import './roles.scss';

type Access = { app: string; actions: string[] };
type Role = { id: string; name: string; access: Access[] };
type Account = { id: string; name: string; role: string; enabled: boolean };
type Data = {
  revision: string;
  roles: Role[];
  accounts: Account[];
  apps: { name: string; title: string; permissions: { id: string; label: string; group: string }[] }[];
};
const blank: Role = { id: '', name: '', access: [] };
export default function Roles() {
  const { token } = useConsole();
  const [data, set] = useState<Data>();
  const [members, tab] = useState(false);
  const [draft, edit] = useState<Role>();
  const [person, assign] = useState<Account>();
  const [password, pw] = useState('');
  const [error, fail] = useState('');
  const [busy, lock] = useState(false);
  const [notice, tell] = useState('');
  const [query, filter] = useState('');
  const ask = useConfirm();
  const guard = useDraft(!!draft || !!person);
  function close() {
    edit(undefined);
    assign(undefined);
    pw('');
    filter('');
    fail('');
  }
  useEffect(() => {
    let alive = true;
    admin<Data>(token, 'auth-roles', '', {})
      .then(v => {
        if (alive) set(v);
      })
      .catch(e => {
        if (alive) fail(e.message);
      });
    return () => {
      alive = false;
    };
  }, [token]);
  async function save(op: string, value: Role | Account) {
    if (!data || busy) return;
    if (
      op.startsWith('delete') &&
      !(await ask({ title: '删除「' + value.name + '」？', description: '此操作无法撤销，相关登录会话将失效。', destructive: true, action: '确认删除' }))
    )
      return;
    lock(true);
    fail('');
    tell('');
    try {
      const next = await admin<Data>(token, 'auth-roles', '', { op, ...value, revision: data.revision, ...(password ? { password } : {}) });
      set(next);
      close();
      tell(op.startsWith('delete') ? '已删除' : '已保存，更改已生效');
    } catch (e) {
      fail((e as Error).message);
    } finally {
      lock(false);
    }
  }
  if (!data) return <Card role='status'>{error || '正在加载角色与权限…'}</Card>;
  const apps = [...data.apps];
  for (const grant of draft?.access ?? [])
    if (!apps.some(a => a.name === grant.app)) apps.push({ name: grant.app, title: grant.app + '（未加载）', permissions: [] });
  function change(app: string, actions?: string[]) {
    if (!draft) return;
    const access = draft.access.filter(x => x.app !== app);
    if (actions) access.push({ app, actions });
    edit({ ...draft, access });
  }
  const alert = error && (
    <p role='alert' className='warn'>
      {error}
    </p>
  );
  return (
    <section className='roles stack'>
      <div className='row'>
        <div className='actions'>
          <Button
            aria-pressed={!members}
            variant={!members ? 'default' : 'outline'}
            onClick={() => {
              tab(false);
              tell('');
            }}
          >
            <ShieldCheck />
            角色 {data.roles.length}
          </Button>
          <Button
            aria-pressed={members}
            variant={members ? 'default' : 'outline'}
            onClick={() => {
              tab(true);
              tell('');
            }}
          >
            <Users />
            成员 {data.accounts.length}
          </Button>
        </div>
        <Button
          disabled={busy || (members && !data.roles.length)}
          onClick={() => {
            fail('');
            tell('');
            if (members) assign({ id: '', name: '', role: data.roles[0].id, enabled: true });
            else edit(blank);
          }}
        >
          <Plus />
          {members ? '添加成员' : '新建角色'}
        </Button>
      </div>
      <p>
        {members ? '每位成员绑定一个角色。停用账号或更换角色后，旧会话立即失效。' : '先创建角色并选择允许访问的应用，再为成员分配角色。管理员保留全部权限。'}
      </p>
      {!person && !draft && alert}
      {notice && <p role='status'>{notice}</p>}
      {members
        ? data.accounts.map(a => (
            <Card key={a.id} className='roleItem'>
              <div>
                <strong>{a.name}</strong>
                <p>
                  {data.roles.find(r => r.id === a.role)?.name} · {a.enabled ? '已启用' : '已停用'}
                </p>
              </div>
              <div className='actions'>
                <Button disabled={busy} onClick={() => assign(a)}>
                  编辑成员
                </Button>
                <Button disabled={busy} onClick={() => save('deleteAccount', a)}>
                  删除
                </Button>
              </div>
            </Card>
          ))
        : data.roles.map(r => {
            const count = data.accounts.filter(a => a.role === r.id).length;
            return (
              <Card key={r.id} className='roleItem'>
                <div>
                  <strong>{r.name}</strong>
                  <p>
                    {count} 名成员 · {r.access.length} 个应用 · {r.access.reduce((n, a) => n + a.actions.length, 0)} 项操作
                  </p>
                  <small>{r.access.map(x => data.apps.find(a => a.name === x.app)?.title || x.app).join('、') || '未授权应用'}</small>
                </div>
                <div className='actions'>
                  <Button disabled={busy} onClick={() => edit(r)}>
                    编辑权限
                  </Button>
                  <Button title={count ? '请先转移成员' : '删除角色'} disabled={busy || !!count} onClick={() => save('deleteRole', r)}>
                    删除
                  </Button>
                </div>
              </Card>
            );
          })}
      {!(members ? data.accounts : data.roles).length && (
        <Card className='roleEmpty'>
          <ShieldCheck size={32} />
          <h2>{members ? '暂无成员' : '暂无自定义角色'}</h2>
          <p>{!data.roles.length ? '创建第一个角色后，即可添加成员。' : '添加成员后，可使用成员账号登录。'}</p>
        </Card>
      )}
      {draft && (
        <Dialog
          title={draft.id ? '编辑权限' : '新建角色'}
          close={() => {
            if (!busy) void guard(close)();
          }}
        >
          <div className='stack roleForm'>
            <label>
              角色名称
              <Input maxLength={48} placeholder='例如 内容编辑' value={draft.name} onInput={e => edit({ ...draft, name: e.currentTarget.value })} />
            </label>
            <p>授权应用后可访问基础只读接口。额外操作需逐项选择，新增操作默认关闭。</p>
            <Input type='search' aria-label='搜索应用和操作' placeholder='搜索应用、分组或操作' value={query} onInput={e => filter(e.currentTarget.value)} />
            {!apps.length && <p>暂无声明权限的应用，请先启用支持权限管理的插件。</p>}
            {apps.map(a => {
              const access = draft.access.find(x => x.app === a.name);
              const actions = access?.actions ?? [];
              const all = [
                ...a.permissions,
                ...actions.filter(id => !a.permissions.some(p => p.id === id)).map(id => ({ id, label: id, group: '已失效，可取消' }))
              ];
              const visible = all.filter(p => [a.name, a.title, p.id, p.label, p.group].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
              if (query && !visible.length && !(a.name + a.title).includes(query)) return null;
              return (
                <div key={a.name} className='roleApp'>
                  <label>
                    <input type='checkbox' checked={!!access} onChange={() => change(a.name, access ? undefined : [])} />
                    <b>{a.title}</b>
                    <small>{access ? actions.length + ' 项操作' : '未授权'}</small>
                  </label>
                  <small>{a.name}</small>
                  {access && (
                    <>
                      <div className='actions'>
                        <Button
                          disabled={!a.permissions.length}
                          onClick={() =>
                            change(
                              a.name,
                              a.permissions.map(p => p.id)
                            )
                          }
                        >
                          选择全部操作
                        </Button>
                        <Button onClick={() => change(a.name, [])}>仅基础访问</Button>
                      </div>
                      {[...new Set(visible.map(p => p.group))].map(group => (
                        <details key={group} open>
                          <summary>
                            <ChevronDown size={14} />
                            {group}
                          </summary>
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
                        </details>
                      ))}
                    </>
                  )}
                </div>
              );
            })}
            {alert}
            <div className='roleSave'>
              <Button variant='default' disabled={busy || !draft.name.trim()} onClick={() => save('role', { ...draft, name: draft.name.trim() })}>
                保存角色
              </Button>
            </div>
          </div>
        </Dialog>
      )}
      {person && (
        <Dialog
          title={person.id ? '编辑成员' : '添加成员'}
          close={() => {
            if (!busy) void guard(close)();
          }}
        >
          <div className='stack roleForm'>
            <label>
              成员账号
              <Input autoComplete='off' maxLength={48} value={person.name} onInput={e => assign({ ...person, name: e.currentTarget.value })} />
            </label>
            <label>
              分配角色
              <select value={person.role} onChange={e => assign({ ...person, role: e.currentTarget.value })}>
                {data.roles.map(r => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {person.id ? '重置密码' : '登录密码'}
              <Input
                type='password'
                autoComplete='new-password'
                maxLength={128}
                placeholder={person.id ? '留空保持原密码' : '至少 8 个字符'}
                value={password}
                onInput={e => pw(e.currentTarget.value)}
              />
            </label>
            <label>
              <input type='checkbox' checked={person.enabled} onChange={() => assign({ ...person, enabled: !person.enabled })} />
              启用账号
            </label>
            {alert}
            <Button
              variant='default'
              disabled={busy || !person.name.trim() || (!person.id && !password)}
              onClick={() => save('account', { ...person, name: person.name.trim() })}
            >
              保存成员
            </Button>
          </div>
        </Dialog>
      )}
    </section>
  );
}

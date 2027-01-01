import { lazy, Suspense } from 'preact/compat';
import { useNavigation } from './navigation';
import { useState, useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { ShieldCheck, Users, Plus } from 'lucide-preact';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card } from '@/components/ui/card';
import { useConfirm } from '@/components/ui/alert-dialog';
import { admin } from '@/api/console';
import { useConsole, EditorActions } from './shared';
import { useDraft } from './drafts';
import './roles.scss';

type Access = { app: string; actions: string[] };
export type Role = { id: string; name: string; access: Access[] };
type Account = { id: string; name: string; role: string; enabled: boolean };
export type Data = {
  revision: string;
  roles: Role[];
  accounts: Account[];
  apps: { name: string; title: string; permissions: { id: string; label: string; group: string }[] }[];
};
const RoleGrants = lazy(() => import('./RoleGrants'));
const blank: Role = { id: '', name: '', access: [] };
export default function Roles() {
  const { token } = useConsole();
  const [data, set] = useState<Data>();
  const [searchTerm, searchList] = useState('');
  const { page, open } = useNavigation();
  const members = page === 22;
  const [draft, edit] = useState<Role>();
  const [person, assign] = useState<Account>();
  const [password, pw] = useState('');
  const [error, fail] = useState('');
  const [busy, lock] = useState(false);
  const [notice, tell] = useState('');
  const ask = useConfirm();
  const editor = useRef<HTMLFieldSetElement>(null);
  const original = draft
    ? data?.roles.find(r => r.id === draft.id) ?? blank
    : person
    ? data?.accounts.find(a => a.id === person.id) ?? { id: '', name: '', role: data?.roles[0]?.id, enabled: true }
    : undefined;
  const dirty = !!password || JSON.stringify(original) !== JSON.stringify(draft ?? person);
  const guard = useDraft(dirty);
  const editing = !!draft || !!person;
  useLayoutEffect(() => {
    if (!editing) return;
    editor.current?.querySelector('input')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [editing]);
  function close() {
    edit(undefined);
    assign(undefined);
    pw('');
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
  const alert = error && (
    <p role='alert' className='warn'>
      {error}
    </p>
  );
  const term = searchTerm.trim().toLowerCase();
  const roles = data.roles.filter(r => [r.name, ...r.access.map(x => x.app)].join(' ').toLowerCase().includes(term));
  const accounts = data.accounts.filter(a => [a.name, data.roles.find(r => r.id === a.role)?.name].join(' ').toLowerCase().includes(term));
  return (
    <section className='roles stack'>
      {!draft && !person && (
        <>
          <div className='row'>
            <div className='actions role-tabs' role='group' aria-label='权限视图'>
              <Button
                aria-pressed={!members}
                variant={!members ? 'selected' : 'ghost'}
                onClick={() => {
                  open(6);
                  searchList('');
                  tell('');
                }}
              >
                <ShieldCheck aria-hidden='true' />
                角色 {data.roles.length}
              </Button>
              <Button
                aria-pressed={members}
                variant={members ? 'selected' : 'ghost'}
                onClick={() => {
                  open(22);
                  searchList('');
                  tell('');
                }}
              >
                <Users aria-hidden='true' />
                成员 {data.accounts.length}
              </Button>
            </div>
            <Button
              variant='default'
              disabled={busy || (members && !data.roles.length)}
              onClick={() => {
                fail('');
                tell('');
                if (members) assign({ id: '', name: '', role: data.roles[0].id, enabled: true });
                else edit(blank);
              }}
            >
              <Plus aria-hidden='true' />
              {members ? '添加成员' : '新建角色'}
            </Button>
          </div>
          <p>
            {members
              ? '每位成员绑定一个角色。停用账号或更换角色后，旧会话立即失效。'
              : '先创建角色并选择允许访问的应用，再为成员分配角色。管理员保留全部权限。'}
          </p>
          <input
            className='list-search'
            type='search'
            aria-label='搜索角色或成员'
            placeholder={members ? '搜索账号或角色' : '搜索角色或应用'}
            value={searchTerm}
            onInput={e => searchList(e.currentTarget.value)}
          />
          {term && !(members ? accounts : roles).length && <p>没有匹配的记录</p>}
          {!person && !draft && alert}
          {notice && <p role='status'>{notice}</p>}
          <div className='role-list data-list'>
            {members
              ? accounts.map(a => (
                  <div key={a.id} className='roleItem'>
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
                      <Button variant='ghost' className='remove-role' disabled={busy} onClick={() => save('deleteAccount', a)}>
                        删除
                      </Button>
                    </div>
                  </div>
                ))
              : roles.map(r => {
                  const count = data.accounts.filter(a => a.role === r.id).length;
                  return (
                    <div key={r.id} className='roleItem'>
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
                        <Button
                          variant='ghost'
                          className='remove-role'
                          title={count ? '请先转移成员' : '删除角色'}
                          disabled={busy || !!count}
                          onClick={() => save('deleteRole', r)}
                        >
                          删除
                        </Button>
                      </div>
                    </div>
                  );
                })}
          </div>
          {!(members ? data.accounts : data.roles).length && (
            <Card className='roleEmpty'>
              <ShieldCheck aria-hidden='true' size={32} />
              <h2>{members ? '暂无成员' : '暂无自定义角色'}</h2>
              <p>{!data.roles.length ? '创建第一个角色后，即可添加成员。' : '添加成员后，可使用成员账号登录。'}</p>
            </Card>
          )}
        </>
      )}
      {draft && (
        <Card className='access-editor'>
          <div className='row'>
            <h2>{draft.id ? '编辑权限' : '新建角色'}</h2>
            <Button disabled={busy} onClick={guard(close)}>
              取消编辑
            </Button>
          </div>
          <fieldset disabled={busy} ref={editor} className='stack roleForm'>
            <label>
              角色名称
              <Input maxLength={48} placeholder='例如 内容编辑' value={draft.name} onInput={e => edit({ ...draft, name: e.currentTarget.value })} />
            </label>
            <Suspense fallback={<p role='status'>正在加载应用权限…</p>}>
              <RoleGrants data={data} draft={draft} edit={edit} />
            </Suspense>
            {alert}
            <EditorActions>
              <small aria-live='polite'>
                已授权 {draft.access.length} 个应用 · {draft.access.reduce((n, x) => n + x.actions.length, 0)} 项操作
              </small>
              <Button
                variant='default'
                loading={busy}
                loadingLabel='保存中…'
                disabled={!draft.name.trim()}
                onClick={() => save('role', { ...draft, name: draft.name.trim() })}
              >
                保存角色
              </Button>
            </EditorActions>
          </fieldset>
        </Card>
      )}
      {person && (
        <Card className='access-editor'>
          <div className='row'>
            <h2>{person.id ? '编辑成员' : '添加成员'}</h2>
            <Button disabled={busy} onClick={guard(close)}>
              取消编辑
            </Button>
          </div>
          <fieldset disabled={busy} ref={editor} className='stack roleForm'>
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
            {!!password && password.trim().length < 8 && <p role='status'>密码至少需要 8 个字符</p>}
            {alert}
            <EditorActions>
              <small>
                {person.enabled ? '可登录' : '已停用'} · {data.roles.find(r => r.id === person.role)?.name}
              </small>
              <Button
                variant='default'
                loading={busy}
                loadingLabel='保存中…'
                disabled={!person.name.trim() || ((!person.id || !!password) && password.trim().length < 8)}
                onClick={() => save('account', { ...person, name: person.name.trim() })}
              >
                保存成员
              </Button>
            </EditorActions>
          </fieldset>
        </Card>
      )}
    </section>
  );
}

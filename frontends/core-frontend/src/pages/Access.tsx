import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Theme } from './Theme';
import { useEffect, useState } from 'preact/hooks';
import { admin, type State } from '@/api/console';
import { Dialog } from './shared';
import './access.scss';

export type Session = { token: string; method: 'code' | 'password' | 'member'; remainingMs: number };

export function PasswordDialog({ session, close, changed }: { session: Session; close: () => void; changed: () => void }) {
  const [value, setValue] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, confirm] = useState('');
  const [error, fail] = useState('');
  const [busy, pending] = useState(false);
  async function submit() {
    pending(true);
    fail('');
    try {
      if (password !== confirmation) throw Error('两次密码不一致');
      await admin(session.token, 'auth-password', '', { value, password });
      changed();
    } catch (e) {
      fail(e instanceof Error ? e.message : '保存失败');
    } finally {
      pending(false);
    }
  }
  return (
    <Dialog
      title={session.method === 'code' ? '设置固定密码' : '修改密码'}
      close={() => {
        if (!busy) close();
      }}
    >
      <form
        className='stack access'
        onSubmit={e => {
          e.preventDefault();
          if (!busy) void submit();
        }}
      >
        <p>保存后全部退出。忘记密码可用验证码重置。</p>
        {session.method === 'password' && (
          <label>
            当前密码
            <Input required type='password' autoComplete='current-password' value={value} onInput={e => setValue(e.currentTarget.value)} />
          </label>
        )}
        <label>
          新密码
          <Input
            required
            minLength={8}
            maxLength={32}
            placeholder='8–32 个字符'
            type='password'
            autoComplete='new-password'
            value={password}
            onInput={e => setPassword(e.currentTarget.value)}
          />
        </label>
        <label>
          确认新密码
          <Input
            required
            minLength={8}
            maxLength={32}
            type='password'
            autoComplete='new-password'
            value={confirmation}
            onInput={e => confirm(e.currentTarget.value)}
          />
        </label>

        {error && <div role='alert'>{error}</div>}
        <Button type='submit' variant='default' disabled={busy}>
          {busy ? '保存中…' : '保存密码并退出'}
        </Button>
      </form>
    </Dialog>
  );
}
export async function memberState(token: string): Promise<State> {
  const { runtime } = await admin<Pick<State, 'runtime'>>(token, 'auth-session', '', {});
  return { runtime, revision: '', fields: [], apps: [], values: {}, exportablePlugins: [] };
}
function loadSession(session: Session) {
  return session.method === 'member' ? memberState(session.token) : admin(session.token);
}
export function Login({ restore, message, enter }: { restore: boolean; message: string; enter: (session: Session, state: State) => void }) {
  const [member, setMember] = useState(false);
  const [name, setName] = useState('');
  const [hasPassword, configured] = useState<boolean>();
  const [codeMode, switchMode] = useState(false);
  const [value, setValue] = useState('');
  const [id, issued] = useState('');
  const [seconds, countdown] = useState(0);
  const [error, fail] = useState('');
  const [busy, pending] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    fail('');
    const options = () => admin<{ hasPassword: boolean }>('', 'auth-options', '', {});
    const initial = restore ? admin<Session>('', 'auth-restore', '', {}).catch(options) : options();
    initial.then(async result => {
        if ('token' in result) {
          const data = await loadSession(result);
          if (active) enter(result, data);
          return;
        }
        if (!active) return;
        switchMode(!result.hasPassword);
        configured(result.hasPassword);
      })
      .catch(() => {
        if (active) fail('连接失败，请重试');
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(() => countdown(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  async function submit(requestCode = false) {
    pending(true);
    fail('');
    try {
      if (requestCode) {
        const result = await admin<{ id: string }>('', 'auth-code', '', {});
        issued(result.id);
        setValue('');
        countdown(30);
        return;
      }
      const result = await admin<Session>(
        '',
        'auth-login',
        '',
        member ? { method: 'member', name, value } : codeMode ? { method: 'code', id, value } : { method: 'password', value }
      );
      try {
        enter(result, await loadSession(result));
      } catch (e) {
        void admin(result.token, 'auth-logout', '', {}).catch(() => {});
        throw e;
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : '登录失败');
    } finally {
      pending(false);
    }
  }
  return (
    <div className='access-page'>
      <Theme />
      <section className='access-intro'>
        <div className='access-brand'>
          <img src='./assets/lemon.svg' alt='' width='37' height='37' />
          ALemonJS
        </div>
        <div className='access-copy'>
          <h1>机器人管理面板</h1>
          <p>管理应用、成员权限与机器人运行状态。</p>
          <img className='access-art' src='./assets/console-bot.svg' alt='' />
        </div>
        <small>ALemonJS Console　v{import.meta.env.FRAMEWORK_VERSION}</small>
      </section>
      <div className='access-panel'>
        <div className='access-form'>
          {hasPassword === undefined ? (
            <div role='status'>
              {error || '正在连接…'}
              {error && <Button onClick={() => retry(attempt + 1)}>重新连接</Button>}
            </div>
          ) : (
            <form
              onSubmit={e => {
                e.preventDefault();
                if (!busy && (!codeMode || id)) void submit();
              }}
            >
              <h2>{member ? '成员登录' : codeMode ? '验证登录' : '密码登录'}</h2>
              <p>
                {member ? '使用分配的账号和密码。' : codeMode ? '请在机器人终端查看验证码。' : '请输入固定密码。'}
              </p>
              {member && (
                <>
                  <label htmlFor='memberName'>成员账号</label>
                  <Input id='memberName' autoComplete='username' required value={name} onInput={e => setName(e.currentTarget.value)} />
                </>
              )}
              <label htmlFor='credential'>{member ? '成员密码' : codeMode ? '验证码' : '固定密码'}</label>
              <div className='access-field'>
                {codeMode ? (
                  <>
                    <Input
                      id='credential'
                      key='code'
                      inputMode='numeric'
                      autoComplete='one-time-code'
                      pattern='[0-9]{8}'
                      required
                      maxLength={8}
                      placeholder='请输入 8 位验证码'
                      value={value}
                      onInput={e => setValue(e.currentTarget.value)}
                    />
                    <Button type='button' disabled={busy || seconds > 0} onClick={() => void submit(true)}>
                      {seconds ? seconds + ' 秒后重发' : id ? '重新获取' : '获取验证码'}
                    </Button>
                  </>
                ) : (
                  <Input
                    id='credential'
                    key='password'
                    required
                    type='password'
                    autoComplete='current-password'
                    placeholder={member ? '请输入成员密码' : '请输入固定密码'}
                    value={value}
                    onInput={e => setValue(e.currentTarget.value)}
                  />
                )}
              </div>
              <div className='access-hint' role='status'>
                {error ? <span role='alert'>{error}</span> : message || (codeMode && id && '终端请求 ' + id.slice(0, 6) + ' · 验证码 5 分钟内有效')}
              </div>
              <Button variant='default' className='access-submit' type='submit' disabled={busy || (codeMode && !id)}>
                {busy ? '处理中…' : '登录'}
              </Button>
              <Button
                type='button'
                className='access-switch'
                disabled={busy}
                onClick={() => {
                  switchMode(member && !hasPassword);
                  setMember(!member);
                  setValue('');
                  fail('');
                }}
              >
                {member ? '返回管理员登录' : '成员登录'}
              </Button>
              {hasPassword && !member && (
                <Button
                  type='button'
                  className='access-switch'
                  disabled={busy}
                  onClick={() => {
                    switchMode(!codeMode);
                    setValue('');
                    fail('');
                  }}
                >
                  {codeMode ? '切换至密码登录' : '切换至验证登录'}
                </Button>
              )}
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

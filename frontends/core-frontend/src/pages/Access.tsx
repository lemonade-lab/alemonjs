import { Eye, EyeOff, Lock, UserRound, KeyRound, ShieldCheck, ArrowRight, ArrowLeft } from 'lucide-preact';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Theme } from './Theme';
import { useEffect, useState } from 'preact/hooks';
import { admin, AdminError, type State } from '@/api/console';
import './access.scss';

export type Session = { token: string; method: 'workbench' | 'code' | 'password' | 'member'; remainingMs: number };

export async function memberState(token: string): Promise<State> {
  const { runtime } = await admin<Pick<State, 'runtime'>>(token, 'auth-session', '', {});
  return { runtime, revision: '', fields: [], apps: [], values: {}, exportablePlugins: [] };
}
function loadSession(session: Session) {
  return session.method === 'member' ? memberState(session.token) : admin(session.token);
}
async function loadNewSession(session: Session) {
  try {
    return await loadSession(session);
  } catch (e) {
    await admin(session.token, 'auth-logout', '', {}).catch(() => {});
    throw e;
  }
}
export function Login({ restore, message, enter }: { restore: boolean; message: string; enter: (session: Session, state: State) => void }) {
  const [reveal, showPassword] = useState(false);
  const [workbench, allowWorkbench] = useState(false);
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
    async function connect() {
      let auto = false;
      if (restore) {
        const session = await admin<Session>('', 'auth-restore', '', {}).catch(error => {
          // Never turn a transient restore failure into an identity change.
          auto = error instanceof AdminError && error.status === 401;
          return undefined;
        });
        if (!active) return;
        if (session) {
          const data = await loadSession(session);
          if (active) enter(session, data);
          return;
        }
      }
      const options = await admin<{ hasPassword: boolean; workbench?: boolean; autoLogin?: boolean }>('', 'auth-options', '', {});
      if (!active) return;
      if (auto && options.workbench && options.autoLogin) {
        try {
          const session = await admin<Session>('', 'auth-login', '', { method: 'workbench' });
          if (!active) return;
          const data = await loadNewSession(session);
          if (active) enter(session, data);
          return;
        } catch {
          // Keep all manual methods available if the workbench cannot issue a ticket.
          if (!active) return;
        }
      }
      switchMode(!options.hasPassword);
      configured(options.hasPassword);
      allowWorkbench(!!options.workbench);
    }
    void connect().catch(() => {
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
  async function submit(requestCode = false, authorize = false) {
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
        authorize
          ? { method: 'workbench' }
          : member
          ? { method: 'member', name, value }
          : codeMode
          ? { method: 'code', id, value }
          : { method: 'password', value }
      );
      enter(result, await loadNewSession(result));
    } catch (e) {
      fail(e instanceof Error ? e.message : '登录失败');
    } finally {
      pending(false);
    }
  }
  if (hasPassword === undefined && !error) return <div role='status' aria-label='正在连接' />;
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
        <small>
          ALemonJS Console{'\u3000'}v{import.meta.env.FRAMEWORK_VERSION}
        </small>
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
              <h2>{member ? '成员登录' : codeMode ? '验证码登录' : '管理员登录'}</h2>
              <p>{member ? '使用管理员分配的账号和密码登录。' : codeMode ? '获取验证码后，请在机器人终端查看。' : '使用固定密码进入框架控制台。'}</p>
              {member && (
                <>
                  <label htmlFor='memberName'>成员账号</label>
                  <div className='access-field'>
                    <UserRound aria-hidden='true' />
                    <Input
                      placeholder='请输入成员账号'
                      id='memberName'
                      autoComplete='username'
                      required
                      value={name}
                      onInput={e => setName(e.currentTarget.value)}
                    />
                  </div>
                </>
              )}
              <label htmlFor='credential'>{member ? '成员密码' : codeMode ? '验证码' : '固定密码'}</label>
              <div className='access-field'>
                {codeMode ? (
                  <>
                    <ShieldCheck aria-hidden='true' />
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
                  <>
                    <Lock aria-hidden='true' />
                    <Input
                      id='credential'
                      key='password'
                      required
                      type={reveal ? 'text' : 'password'}
                      autoComplete='current-password'
                      placeholder={member ? '请输入成员密码' : '请输入固定密码'}
                      value={value}
                      onInput={e => setValue(e.currentTarget.value)}
                    />
                    <Button type='button' variant='ghost' aria-label={reveal ? '隐藏密码' : '显示密码'} onClick={() => showPassword(!reveal)}>
                      {reveal ? <EyeOff /> : <Eye />}
                    </Button>
                  </>
                )}
              </div>
              <div className='access-hint' role='status'>
                {error ? <span role='alert'>{error}</span> : message || (codeMode && id && '终端请求 ' + id.slice(0, 6) + ' · 验证码 5 分钟内有效')}
              </div>
              <Button variant='default' className='access-submit' type='submit' loading={busy} disabled={codeMode && !id}>
                登录 <ArrowRight aria-hidden='true' />
              </Button>
              {workbench && !member && (
                <Button type='button' variant='outline' disabled={busy} onClick={() => void submit(false, true)}>
                  使用 AlemonX 管理员身份登录
                </Button>
              )}
              <div className='access-modes'>
                <Button
                  type='button'
                  className='access-switch'
                  disabled={busy}
                  onClick={() => {
                    showPassword(false);
                    switchMode(member && !hasPassword);
                    setMember(!member);
                    setValue('');
                    fail('');
                  }}
                >
                  {member ? <ArrowLeft /> : <UserRound />}
                  {member ? '返回管理员登录' : '成员登录'}
                </Button>
                {hasPassword && !member && (
                  <Button
                    type='button'
                    className='access-switch'
                    disabled={busy}
                    onClick={() => {
                      showPassword(false);
                      switchMode(!codeMode);
                      setValue('');
                      fail('');
                    }}
                  >
                    {codeMode ? <Lock /> : <KeyRound />}
                    {codeMode ? '密码登录' : '验证码登录'}
                  </Button>
                )}
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}

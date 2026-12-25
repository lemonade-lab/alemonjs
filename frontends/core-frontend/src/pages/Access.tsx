import { useEffect, useState } from 'react';
import { admin, type State } from '@/api/console';
import { Dialog } from './shared';

const labels = { password: '密码登录', code: '临时登录', token: '管理令牌' };
type Method = keyof typeof labels;
export type Session = { token: string; method: Method; remainingMs: number };

export function Access({
  session,
  close,
  enter,
  changed
}: {
  session?: Session;
  close: () => void;
  enter: (session: Session, state: State) => void;
  changed: () => void;
}) {
  const [method, select] = useState<Method>('password');
  const [value, setValue] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, confirm] = useState('');
  const [error, fail] = useState('');
  const [id, issued] = useState('');
  const [seconds, countdown] = useState(0);
  const [busy, pending] = useState(false);
  useEffect(() => {
    if (!seconds) return;
    const timer = setTimeout(() => countdown(seconds - 1), 1000);
    return () => clearTimeout(timer);
  }, [seconds]);
  function switchTo(next: Method) {
    select(next);
    setValue('');
    fail('');
  }
  async function submit(requestCode = false) {
    pending(true);
    fail('');
    try {
      if (session) {
        if (password !== confirmation) throw Error('两次输入的新密码不一致');
        await admin(session.token, 'auth-password', '', { value, password });
        changed();
      } else if (requestCode) {
        const result = await admin<{ id: string }>('', 'auth-code', '', {});
        issued(result.id);
        setValue('');
        countdown(30);
      } else {
        const result = await admin<Session>('', 'auth-login', '', { method, id, value });
        try {
          enter(result, await admin(result.token));
        } catch (error) {
          void admin(result.token, 'auth-logout', '', {}).catch(() => {});
          throw error;
        }
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : '请求失败');
    } finally {
      pending(false);
    }
  }
  return (
    <Dialog
      title={session ? '设置固定密码' : '管理登录'}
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
        {session ? (
          <>
            <p>保存后所有管理会话将退出，请用新密码重新登录。忘记密码时可通过临时登录重置。</p>
            {session.method === 'password' && (
              <label>
                当前密码
                <input required type='password' autoComplete='current-password' value={value} onChange={e => setValue(e.target.value)} />
              </label>
            )}
            <label>
              新密码
              <input
                required
                minLength={12}
                maxLength={128}
                placeholder='12–128 个字符'
                type='password'
                autoComplete='new-password'
                value={password}
                onChange={e => setPassword(e.target.value)}
              />
            </label>
            <label>
              确认新密码
              <input required type='password' autoComplete='new-password' value={confirmation} onChange={e => confirm(e.target.value)} />
            </label>
          </>
        ) : (
          <>
            <div className='access-methods'>
              {(Object.keys(labels) as Method[]).map(m => (
                <button type='button' key={m} disabled={busy} aria-pressed={method === m} onClick={() => switchTo(m)}>
                  {labels[m]}
                </button>
              ))}
            </div>
            {method === 'code' ? (
              <>
                <p>点击获取后，在运行机器人的终端查看验证码。临时访问有效期为 30 分钟，登录后可设置或重置固定密码。</p>
                <button type='button' disabled={busy || seconds > 0} onClick={() => void submit(true)}>
                  {seconds ? seconds + ' 秒后可重新获取' : id ? '重新获取验证码' : '获取验证码'}
                </button>
                {id && <small role='status'>请查看终端请求 {id.slice(0, 6)}，验证码 5 分钟内有效。</small>}
                <label>
                  终端验证码
                  <input
                    required
                    inputMode='numeric'
                    pattern='[0-9]{8}'
                    maxLength={8}
                    autoComplete='one-time-code'
                    placeholder='8 位数字'
                    value={value}
                    onChange={e => setValue(e.target.value)}
                  />
                </label>
              </>
            ) : (
              <label>
                {method === 'token' ? '管理令牌' : '固定密码'}
                <input
                  key={method}
                  required
                  autoFocus
                  type='password'
                  placeholder={method === 'token' ? 'ALEMONJS_CONSOLE_TOKEN' : '请输入固定密码'}
                  autoComplete={method === 'token' ? 'off' : 'current-password'}
                  value={value}
                  onChange={e => setValue(e.target.value)}
                />
              </label>
            )}
          </>
        )}
        {error && <div role='alert'>{error}</div>}
        <button className='primary' disabled={busy || (!session && method === 'code' && !id)}>
          {busy ? '处理中…' : session ? '保存密码并退出' : '登录'}
        </button>
        {!session && method === 'password' && (
          <button type='button' disabled={busy} onClick={() => switchTo('code')}>
            首次使用或忘记密码？临时登录
          </button>
        )}
      </form>
    </Dialog>
  );
}

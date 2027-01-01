import { KeyRound } from 'lucide-preact';
import { useDraft } from './drafts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useState, useRef } from 'preact/hooks';
import { admin } from '@/api/console';
import type { Session } from './Access';
import { Dialog } from './shared';
export default function PasswordDialog({ session, close, changed }: { session: Session; close: () => void; changed: () => void }) {
  const repeat = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, confirm] = useState('');
  const [error, fail] = useState('');
  const [busy, pending] = useState(false);
  const guard = useDraft(!!(value || password || confirmation));
  async function submit() {
    pending(true);
    fail('');
    try {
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
      icon={KeyRound}
      locked={busy}
      title={session.method === 'code' ? '设置固定密码' : '修改密码'}
      close={() => {
        if (!busy) void guard(close)();
      }}
    >
      <form
        className='stack access'
        onSubmit={e => {
          e.preventDefault();
          if (busy) return;
          if (password !== confirmation) {
            fail('两次密码不一致');
            repeat.current?.focus();
            return;
          }
          void submit();
        }}
      >
        <fieldset className='password-fields' disabled={busy}>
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
              onInput={e => {
                fail('');
                setPassword(e.currentTarget.value);
              }}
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
              ref={repeat}
              aria-invalid={!!error && password !== confirmation}
              aria-describedby={error ? 'password-error' : undefined}
              value={confirmation}
              onInput={e => {
                fail('');
                confirm(e.currentTarget.value);
              }}
            />
          </label>
        </fieldset>
        <p className='setting-note'>保存后所有会话都会退出。忘记密码可用验证码重置。</p>
        {error && (
          <div id='password-error' role='alert'>
            {error}
          </div>
        )}
        <div className='actions'>
          <Button type='button' variant='ghost' disabled={busy} onClick={guard(close)}>
            取消
          </Button>
          <Button type='submit' variant='default' loading={busy} loadingLabel='保存中…'>
            保存密码并退出
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

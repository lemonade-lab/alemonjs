import './diagnostics.scss';
import { Input } from '@/components/ui/input';
import { useEffect, useState } from 'preact/hooks';
import { admin } from '../api/console';
import { useConsole, Dialog } from './shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Alert } from '@/components/ui/alert';

type Result = { handler: string; event: { name: string; IsAtMe: boolean; MessageText: string }; messages: string[]; steps: { label: string; ms: number }[] };
export default function Offline() {
  const { token } = useConsole();
  const [env, setEnv] = useState<{ available: boolean; custom: boolean }>();
  const [kind, choose] = useState('group');
  const [text, edit] = useState('你好');
  const [result, show] = useState<Result>();
  const [open, inspect] = useState(false);
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  useEffect(() => {
    void admin<{ available: boolean; custom: boolean }>(token, 'offline-test', '', { preview: true })
      .then(setEnv)
      .catch(e => fail(String(e)));
  }, []);
  async function run() {
    if (busy || !text.trim() || !env?.available) return;
    wait(true);
    fail('');
    show(undefined);
    try {
      show(await admin<Result>(token, 'offline-test', '', { kind, text }));
    } catch (e) {
      fail(String(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Card>
      <h2>离线消息调试</h2>
      <p>仅使用测试账号。样本不会发送到真实平台，请勿输入凭据或私人消息。</p>
      {error && <Alert variant='warning'>{error}</Alert>}
      <p>脱敏样本 · test-bot / test-user · 你好</p>
      <div className='debug-chat data-list' aria-live='polite'>
        <small>test-user · {result ? '测试消息' : '输入预览'}</small>
        <div>{result?.event.MessageText ?? (env?.available ? text || '…' : '你好')}</div>
        {result && (
          <>
            <small>test-bot · 模拟回复 · {result.messages.length}</small>
            {result.messages.map((m, i) => (
              <div key={i}>{m || '非文本消息'}</div>
            ))}
          </>
        )}
      </div>
      {env && !env.available && <p>当前主机未配置隔离环境，仅显示样本。</p>}
      {env?.available && (
        <>
          <p>测试处理器 · {env.custom ? '服务器指定的独立处理器' : '内置回声示例'}</p>
          <fieldset disabled={busy} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <select
              className='h-9 min-w-0 rounded-md border border-solid border-input bg-background px-3 py-1 text-sm'
              aria-label='测试场景'
              value={kind}
              onChange={e => {
                show(undefined);
                choose(e.currentTarget.value);
              }}
            >
              <option value='group'>群聊</option>
              <option value='private'>私聊</option>
              <option value='mention'>群聊提及</option>
            </select>
            <Input
              style={{ flex: '1 1 156px' }}
              aria-label='测试消息'
              maxLength={1000}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.isComposing) {
                  e.preventDefault();
                  void run();
                }
              }}
              value={text}
              onInput={e => {
                show(undefined);
                edit(e.currentTarget.value);
              }}
            />
            <Button
              variant='ghost'
              onClick={() => {
                edit('你好');
                choose('group');
                show(undefined);
                fail('');
              }}
            >
              重置样本
            </Button>
            <Button className='run-sample' variant='default' disabled={!text.trim()} onClick={run}>
              {busy ? '隔离执行中…' : '运行样本'}
            </Button>
            <Button disabled={!result} onClick={() => inspect(true)}>
              执行详情
            </Button>
          </fieldset>
        </>
      )}
      {result && open && (
        <Dialog title='执行详情' close={() => inspect(false)}>
          <div style={{ overflowWrap: 'anywhere' }}>
            <h3>
              测试事件 · {result.event.name}
              {result.event.IsAtMe ? ' · 提及机器人' : ''}
            </h3>
            <p>执行处理器 · {result.handler}</p>
            <ol className='data-list text-sm tabular-nums' style={{ paddingInlineStart: 18 }}>
              {result.steps.map(s => (
                <li key={s.label}>
                  +{s.ms.toFixed(2)} ms{'\u3000'}
                  {s.label}
                </li>
              ))}
            </ol>
          </div>
        </Dialog>
      )}
    </Card>
  );
}

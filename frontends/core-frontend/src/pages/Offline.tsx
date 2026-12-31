import { Input } from '@/components/ui/input';
import { useEffect, useState } from 'preact/hooks';
import { admin } from '../api/console';
import { useConsole } from './shared';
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
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  useEffect(() => {
    void admin<{ available: boolean; custom: boolean }>(token, 'offline-test', '', { preview: true })
      .then(setEnv)
      .catch(e => fail(String(e)));
  }, []);
  async function run() {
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
      {env && !env.available && <p>当前主机未配置隔离环境，仅显示样本。</p>}
      {env?.available && (
        <>
          <p>测试处理器 · {env.custom ? '服务器指定的独立处理器' : '内置回声示例'}</p>
          <fieldset disabled={busy} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <select className='h-9 min-w-0 rounded-md border border-solid border-input bg-background px-3 py-1 text-sm' aria-label='测试场景' value={kind} onChange={e => choose(e.currentTarget.value)}>
              <option value='group'>群聊</option>
              <option value='private'>私聊</option>
              <option value='mention'>群聊提及</option>
            </select>
            <Input className='min-w-0 flex-1' aria-label='测试消息' maxLength={1000} value={text} onInput={e => edit(e.currentTarget.value)} />
            <Button disabled={!text.trim()} onClick={run}>
              {busy ? '隔离执行中…' : '运行样本'}
            </Button>
          </fieldset>
        </>
      )}
      {result && (
        <div style={{ overflowWrap: 'anywhere' }}>
          <h3>
            测试事件 · {result.event.name}
            {result.event.IsAtMe ? ' · 提及机器人' : ''}
          </h3>
          <p>{result.event.MessageText}</p>
          <p>执行处理器 · {result.handler}</p>
          <ol className='text-sm tabular-nums' style={{paddingInlineStart:18}}>
            {result.steps.map(s => (
              <li key={s.label}>
                +{s.ms.toFixed(2)} ms　{s.label}
              </li>
            ))}
          </ol>
          <h3>模拟回复 · {result.messages.length}</h3>
          {result.messages.map((m, i) => (
            <p key={i}>{m || '非文本消息'}</p>
          ))}
        </div>
      )}
    </Card>
  );
}

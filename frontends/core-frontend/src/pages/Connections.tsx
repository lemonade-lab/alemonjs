import './diagnostics.scss';
import { Summary } from './Summary';
import { useConfirm } from '@/components/ui/alert-dialog';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useState, useEffect, useRef } from 'preact/hooks';
import { admin } from '../api/console';
import { useConsole } from './shared';

export default function Connections() {
  const [loaded, markLoaded] = useState(false);
  const [connectionError, connectionFailed] = useState('');
  const ask = useConfirm();
  const { token, save, busy } = useConsole();
  const [pendingBot, pending] = useState('');
  const [notice, notify] = useState('');
  const [bots, setBots] = useState<
    {
      Platform: string;
      BotId: string;
      state: string;
      health?: { exchange: boolean; received?: number; heartbeat?: boolean; failure?: number; capabilities: Record<string, boolean> };
      canReconnect?: boolean;
      reconnects?: number;
    }[]
  >([]);
  async function connections() {
    try {
      connectionFailed('');
      setBots(await admin<typeof bots>(token, 'bots', '', {}));
      markLoaded(true);
    } catch (e) {
      connectionFailed(String(e));
    }
  }
  async function reconnect(Platform: string, BotId: string) {
    if (
      pendingBot ||
      !(await ask({
        title: '重连机器人账号',
        action: '确认重连',
        description: '仅断开并重新连接 ' + Platform + ' · ' + BotId + '。进行中的消息可能中断。',
        destructive: true
      }))
    )
      return;
    pending(BotId);
    notify(BotId + ' · 正在请求重连');
    try {
      if (!(await save('reconnect', { Platform, BotId }))) {
        notify(BotId + ' · 请求未确认，请检查登录状态');
        return;
      }
      notify(BotId + ' · 已请求，等待连接恢复');
      const deadline = Date.now() + 30000;
      do {
        await new Promise(resolve => setTimeout(resolve, 1500));
        if (!live.current) return;
        const accounts = await admin<typeof bots>(token, 'bots', '', {});
        setBots(accounts);
        const bot = accounts.find(b => b.Platform === Platform && b.BotId === BotId);
        if (bot?.state === 'ready' && bot.canReconnect) {
          notify(BotId + ' · 连接已恢复');
          return;
        }
      } while (Date.now() < deadline);
      notify(BotId + ' · 等待超时，请检查是否需要重新登录');
    } catch {
      notify(BotId + ' · 查询失败，请刷新连接');
    } finally {
      pending('');
    }
  }
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    void connections();
    return () => {
      live.current = false;
    };
  }, []);
  return (
    <Card>
      <div className='row'>
        <h2>平台连接</h2>
        <Button onClick={connections}>刷新连接</Button>
      </div>
      {loaded && !connectionError && (
        <Summary
          values={{
            平台数: new Set(bots.map(b => b.Platform)).size,
            已连接: bots.filter(b => b.state === 'ready').length,
            其他状态: bots.filter(b => b.state !== 'ready').length
          }}
        />
      )}
      {notice && <p role='status'>{notice}</p>}
      {connectionError && <Alert variant='warning'>{connectionError}</Alert>}
      {loaded && !connectionError && !bots.length && <p>尚未收到账号状态</p>}
      <div className='data-list'>
        {bots.map(b => (
          <div className='row connection-row' key={b.Platform + '-' + b.BotId}>
            <div style={{ overflowWrap: 'anywhere' }}>
              <b>
                {b.Platform} · {b.BotId}
              </b>
              {b.health && (
                <p>
                  {b.health.exchange ? '已收消息，回复接口成功' : b.health.failure ? '回复失败' : b.health.received ? '已收到消息，待回复验证' : '待收发验证'}
                  {b.health.heartbeat !== undefined && (b.health.heartbeat ? ' · 心跳已确认' : ' · 等待心跳')}
                  {b.health.capabilities.sendPrivate && ' · 私聊'}
                  {b.health.capabilities.sendChannel && ' · 群聊'}
                </p>
              )}
            </div>
            <Badge variant={b.state === 'ready' ? 'success' : 'secondary'}>
              {b.state === 'observed' ? '已收到事件' : b.state === 'ready' ? '在线' : b.state}
              {b.reconnects !== undefined ? ' · 重连 ' + b.reconnects + ' 次' : ''}
            </Badge>
            {b.canReconnect ? (
              <Button disabled={busy || !!pendingBot} onClick={() => reconnect(b.Platform, b.BotId)}>
                独立重连
              </Button>
            ) : (
              <small>未确认支持独立重连</small>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}

import { statfsSync } from 'node:fs';
import { policies, type Alerts } from './operations-policy.js';
import { deliveryWindow } from './traffic.js';
import { connectionSnapshot, reconnectAccount } from './connections.js';
import { getRuntimeApp } from '../store.js';
import { unloadAppPackage } from '../load-modules/loadChild.js';
import { sendAction } from '../cbp/processor/actions.js';
import { recordLog } from '../../../common/recent-logs.js';
import { home } from './storage.js';
import { ResultCode } from '../../../common/variable.js';
import { failureStreaks } from './metrics.js';

type Event = { time: number; key: string; text: string; result: string };
const events: Event[] = [];
const active = new Map<string, number>();
const offlineSince = new Map<string, number>();

export const alertHistory = () => events;
export async function notify(rule: Alerts, key: string, text: string, action?: () => Promise<unknown>) {
  const results: string[] = [];
  const event = { time: Date.now(), key, text, result: '处理中' };

  events.unshift(event);
  if (events.length > 100) { events.pop(); }
  recordLog('warn', [text], '运行告警');
  if (action) {
    try {
      await action();
      results.push('已执行恢复动作');
    } catch {
      results.push('恢复动作失败');
    }
  }
  if (rule.webhook) {
    try {
      const response = await fetch(rule.webhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ key, text, time: event.time }),
        redirect: 'error',
        signal: AbortSignal.timeout(5000)
      });

      await response.body?.cancel();
      results.push(response.ok ? 'Webhook 已送达' : 'Webhook 拒绝');
    } catch {
      results.push('Webhook 失败');
    }
  }
  if (rule.bot && rule.destination) {
    try {
      const params = { format: [{ type: 'Text' as const, value: text }] };
      const res = await sendAction(
        rule.channel
          ? { action: 'message.send.channel', payload: { ChannelId: rule.destination, BotId: rule.bot, params } }
          : { action: 'message.send.user', payload: { UserId: rule.destination, BotId: rule.bot, params } }
      );

      results.push(res.some(r => r.code === ResultCode.Ok) ? '机器人已发送' : '机器人发送失败');
    } catch {
      results.push('机器人发送失败');
    }
  }
  event.result = results.join(' · ') || '已记录';
}
export async function monitor(
  rule: Alerts,
  sample: {
    memory: number;
    disk: number;
    pending: number;
    total: number;
    failed: number;
    errors: [string, number][];
    bots: Awaited<ReturnType<typeof connectionSnapshot>>;
  },
  now = Date.now()
) {
  const current = new Set<string>();
  const raise = async (key: string, text: string, action?: () => Promise<unknown>) => {
    current.add(key);
    if (active.has(key) && now - active.get(key) < 300000) { return; }
    active.set(key, now);
    await notify(rule, key, text, action);
  };

  if (rule.memory && sample.memory >= rule.memory) { await raise('memory', '内存占用 ' + Math.round(sample.memory) + ' MiB'); }
  if (rule.disk && sample.disk < rule.disk) { await raise('disk', '磁盘剩余 ' + Math.floor(sample.disk) + ' MiB'); }
  if (rule.backlog && sample.pending >= rule.backlog) { await raise('backlog', '发送积压 ' + sample.pending); }
  if (rule.failures && sample.total && (sample.failed * 100) / sample.total >= rule.failures) { await raise('failures', '近一分钟发送失败 ' + sample.failed + '/' + sample.total); }
  for (const [app, n] of sample.errors) {
    if (rule.errors && n >= rule.errors) {
      const pause = rule.pause && getRuntimeApp(app)?.kind === 'plugin' && getRuntimeApp(app)?.status === 'ready';

      await raise(
        'errors/' + app,
        app + ' 连续异常 ' + n + ' 次',
        pause
          ? async () => {
              await unloadAppPackage(app);
              failureStreaks.delete(app);
            }
          : undefined
      );
    }
  }
  const observed = new Set(sample.bots.map(bot => bot.key));

  for (const key of offlineSince.keys()) { if (!observed.has(key)) { offlineSince.delete(key); } }
  for (const bot of sample.bots) {
    if (!rule.offline || !['offline', 'stopped', 'reconnecting', 'disconnected', 'failed'].includes(bot.state)) {
      offlineSince.delete(bot.key);
      continue;
    }
    if (!offlineSince.has(bot.key)) { offlineSince.set(bot.key, now); }
    if (now - offlineSince.get(bot.key) >= rule.offline * 1000) {
      await raise(
        'offline/' + bot.key,
        bot.Platform + ' · ' + bot.BotId + ' 离线',
        rule.reconnect && bot.canReconnect ? () => reconnectAccount(bot.Platform, bot.BotId) : undefined
      );
    }
  }
  for (const key of active.keys()) { if (!current.has(key)) { active.delete(key); } }
}
export async function inspectAlerts() {
  const rule = policies().alerts;

  if (!rule) { return; }
  const fs = statfsSync(home());

  await monitor(rule, {
    memory: process.memoryUsage().rss / 1048576,
    disk: (fs.bavail * fs.bsize) / 1048576,
    ...deliveryWindow(),
    errors: [...failureStreaks],
    bots: rule.offline ? await connectionSnapshot(true) : []
  });
}

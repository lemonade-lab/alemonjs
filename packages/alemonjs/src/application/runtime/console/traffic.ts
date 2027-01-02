import Denque from 'denque';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { policies, type Traffic } from './operations-policy.js';
import { runtimeScope } from '../../../common/runtime-scope.js';

const recent = new Map<string, number>();
const limits = new Map<string, { at: number; count: number }>();
const active = new Map<string, number>();
const notified = new WeakSet<object>();
let last: Traffic,
  pending = 0,
  tail = Promise.resolve(),
  next = 0;
// Keep expired records until capacity eviction: a clock rollback can make them visible again.
const sends = new Denque<{ time: number; failed: boolean }>();
let expired = 0;
let failures = 0;
let lastRead = -Infinity;
let unordered = false;

export function deliveryWindow() {
  const now = Date.now();
  const cutoff = now - 60000;

  if (unordered || now < lastRead) {
    // Rebuild only on clock discontinuities. While timestamps are out of order
    // the active records need not form a suffix.
    let lastTime = -Infinity;

    unordered = false;
    expired = 0;
    failures = 0;
    for (let i = 0; i < sends.length; i++) {
      const item = sends.peekAt(i);

      if (item.time < lastTime) { unordered = true; }
      lastTime = item.time;
      if (item.time <= cutoff) { expired++; } else if (item.failed) { failures++; }
    }
  } else {
    while (expired < sends.length && sends.peekAt(expired).time <= cutoff) {
      if (sends.peekAt(expired).failed) { failures--; }
      expired++;
    }
  }
  lastRead = now;

  return { pending, total: sends.length - expired, failed: failures };
}
export function delivery(failed: boolean) {
  const time = Date.now();

  if (time < sends.peekBack()?.time) { unordered = true; }
  if (sends.length === 2048) {
    const item = sends.shift();

    if (expired) { expired--; } else if (item.failed) { failures--; }
  }
  sends.push({ time, failed });
  if (failed) { failures++; }
}
export async function sendQueued<T>(run: () => Promise<T>, full: () => T) {
  const t = policies().traffic;

  if (!t?.queue && !t?.spacing) { return run(); }
  if (pending >= (t.queue || 100)) { return full(); }
  pending++;
  const task = tail.then(async () => {
    if (next > Date.now()) { await wait(next - Date.now()); }
    next = Date.now() + t.spacing;

    return run();
  });

  tail = task.then(
    () => {},
    () => {}
  );
  try {
    return await task;
  } finally {
    pending--;
  }
}
function matches(t: Traffic, event: any) {
  return (!t.platform || t.platform === event.Platform) && (!t.bot || t.bot === event.BotId) && !(t.exempt && event.IsMaster === true);
}
export function maintained(t: Traffic, now = Date.now()) {
  return t?.maintenance && (!t.start || now >= t.start) && (!t.end || now < t.end);
}
export function admission(event: any, now = Date.now()) {
  const t = policies().traffic;

  if (!t || !matches(t, event)) { return ''; }
  if (last !== t) {
    last = t;
    limits.clear();
    recent.clear();
  }
  if (t.loop && (event.IsBot || (event.UserId && event.UserId === event.BotId))) { return '机器人循环防护'; }
  if (!t.app && maintained(t, now)) { return '维护中'; }
  if (t.memory && process.memoryUsage().rss >= t.memory * 1048576) { return '高负载保护'; }
  const group = event.IsPrivate ? '' : event.Target?.targetId || event.ChannelId;
  const key = JSON.stringify([event.Platform, event.BotId, group, event.UserId]);
  const hash
    = t.duplicate && event.MessageText
      ? createHash('sha256')
          .update(key + event.MessageText)
          .digest('hex')
      : '';

  if (hash && (recent.get(hash) ?? 0) > now) { return '重复消息'; }
  // 先判定全部配额，只有获准的消息才占用去重窗口和限频额度。
  const quotas = [
    [JSON.stringify(['user', event.Platform, event.BotId, event.UserId]), t.sender],
    [JSON.stringify(['group', event.Platform, event.BotId, group]), group ? t.group : 0]
  ] as const;

  for (const [k, max] of quotas) {
    if (!max) { continue; }
    const v = limits.get(k);

    if (v && now - v.at < 60000 && v.count >= max) { return '请求过于频繁'; }
  }
  if (hash) {
    if (recent.size >= 10000 && !recent.has(hash)) { recent.delete(recent.keys().next().value); }
    recent.set(hash, now + t.duplicate);
  }
  for (const [k, max] of quotas) {
    if (!max) { continue; }
    const v = limits.get(k);

    if (!v && limits.size >= 20000) { limits.delete(limits.keys().next().value); }
    if (!v || now - v.at >= 60000) { limits.set(k, { at: now, count: 1 }); } else { v.count++; }
  }

  return '';
}
export function pluginAdmission(event: any, app: string) {
  const t = policies().traffic;

  if (!app || !t || !matches(t, event) || !['message.create', 'private.message.create'].includes(event.name)) { return ''; }
  if (t.app === app && maintained(t)) { return '维护中'; }
  if (t.concurrent && (!t.app || t.app === app) && (active.get(app) || 0) >= t.concurrent) { return '插件并发已满'; }

  return '';
}
export const hasActiveHandlers = (name: string) => !!active.get(name);
export function enterHandler(name: string) {
  if (!name || runtimeScope.getStore()) { return; }
  active.set(name, (active.get(name) || 0) + 1);

  return () => {
    const n = active.get(name) - 1;

    if (n) { active.set(name, n); } else { active.delete(name); }
  };
}
export async function maintenanceReply(event: any) {
  const text = policies().traffic?.note;

  if (!text || notified.has(event) || event.IsBot) { return; }
  notified.add(event);
  const { useMessage } = await import('../../hooks/message.js');
  const { Format } = await import('../../format/message-format.js');

  await useMessage(event)[0].send({ format: Format.create().addText(text) });
}

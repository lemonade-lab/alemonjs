import { bindErrorTrace } from '../plugin-errors.js';
import { randomUUID } from 'node:crypto';
import { recordLog } from '../../../common/recent-logs.js';
import { runtimeScope } from '../../../common/runtime-scope.js';

type Step = { ms: number; label: string; plugin?: string };
type Trace = { id: string; time: number; account: string; steps: Step[]; result: string; truncated?: boolean };
const active = new WeakMap<object, { start: number; trace: Trace }>();
const completed: Trace[] = [];
const retention = 15 * 60_000;
let expiry: ReturnType<typeof setTimeout>;

function expire() {
  const now = Date.now();

  for (let i = completed.length - 1; i >= 0; i--) {
    if (completed[i].time <= now - retention) { completed.splice(i, 1); }
  }
  expiry = completed.length ? setTimeout(expire, Math.max(1, Math.min(...completed.map(t => t.time)) + retention - now)).unref() : undefined;
}

export function currentTraceId(event?: object) {
  return event && active.get(event)?.trace.id;
}

export function beginTrace(event: object) {
  if (runtimeScope.getStore()) { return; }
  const account = [event['Platform'], event['BotId']].map(x => String(x ?? '?').slice(0, 64)).join('/');
  const trace: Trace = { id: randomUUID(), time: Date.now(), account, steps: [], result: '' };

  bindErrorTrace(event, trace.id);
  active.set(event, { start: performance.now(), trace });
  traceStep(event, '框架收到标准事件');
}

export function traceStep(event: object, label: string, plugin?: string) {
  const current = active.get(event);

  if (!current) { return; }
  const { start, trace } = current;

  if (trace.steps.length >= 48) {
    trace.truncated = true;

    return;
  }
  trace.steps.push({ ms: Math.round((performance.now() - start) * 100) / 100, label, plugin });
}

export function endTrace(event: object, reason: string) {
  const current = active.get(event);

  if (!current) { return; }
  const { trace } = current;
  const has = (label: string) => trace.steps.some(s => s.label === label);
  const sent = event['_sendSucceeded'] || event['_has_send_success'];
  const attempted = event['_sendAttempted'] || event['_has_send_attempt'];

  trace.result
    = reason === 'error' || has('指令异常')
      ? '处理异常'
      : event['_lastSendError'] || event['_last_send_error']
      ? '发送失败'
      : sent
      ? '发送成功'
      : attempted
      ? '未收到回执'
      : has('权限拒绝')
      ? '权限拒绝'
      : reason === 'filtered'
      ? '已过滤'
      : reason === 'consumed' || has('指令完成')
      ? '已处理，未发送'
      : '未匹配';
  traceStep(event, trace.result);
  active.delete(event);
  completed.unshift(trace);
  if (completed.length > 100) { completed.pop(); }
  if (!expiry) { expire(); }
  recordLog(['处理异常', '发送失败'].includes(trace.result) ? 'error' : 'info', [trace.account, trace.result], '消息追踪', trace.id);
}

export function traces() {
  const cutoff = Date.now() - retention;

  return completed.filter(t => t.time >= cutoff);
}

// Keep command identity separate from the public trace payload.
const finished = new WeakMap<Trace, Set<string>>();

export function traceCommand(event: object, id: string) {
  const trace = active.get(event)?.trace;

  if (!trace) { return; }
  const ids = finished.get(trace) ?? new Set<string>();

  if (ids.size < 48) { ids.add(id); }
  finished.set(trace, ids);
}

export function recentlyReplied(id: string, app: string) {
  return traces().some(trace => finished.get(trace)?.has(id)
    && trace.steps.some(step => step.label === '发送成功回执' && step.plugin === app));
}

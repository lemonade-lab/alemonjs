import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { runtimeScope } from '../../../common/runtime-scope.js';
import type { MessageTrace, TraceStep } from '../../../types/console-debug.js';

export const simulation = new AsyncLocalStorage<{ home: string; execute: Set<string>; trace?: MessageTrace }>();
const traces: MessageTrace[] = [];
const active = new WeakMap<object, { trace: MessageTrace; start: number }>();
let until = 0;
let expiry: ReturnType<typeof setTimeout> | undefined;

function prune() {
  clearTimeout(expiry);
  const now = Date.now();

  while (traces.length > 100 || traces.at(-1)?.time <= now - 600000) {
    traces.pop();
  }
  if (traces.length) {
    expiry = setTimeout(prune, traces.at(-1).time + 600001 - now);
    expiry.unref();
  }
}
export function diagnostics(action?: string) {
  if (action === 'start') {
    until = Date.now() + 600000;
  }
  if (action === 'stop') {
    until = 0;
  }
  if (action === 'clear') {
    traces.length = 0;
  }
  prune();

  return { until, traces: traces.map(t => ({ ...t, summary: explain(t) })) };
}
export function beginTrace(event: object, select: string) {
  const test = simulation.getStore();

  if (!test && (Date.now() >= until || runtimeScope.getStore())) {
    return;
  }
  if (!['message.create', 'private.message.create', 'member.add', 'member.remove'].includes(select)) {
    return;
  }
  const trace: MessageTrace = {
    id: randomUUID(),
    time: Date.now(),
    mode: test ? 'test' : 'live',
    platform: String(event['Platform'] ?? '').slice(0, 60),
    messageId: String(event['MessageId'] ?? '').slice(0, 100),
    scope: select.startsWith('private') ? '私聊' : event['Target']?.scope === 'channel' ? '频道' : '群聊',
    duration: 0,
    steps: [],
    reason: '',
    attempted: false,
    delivered: false
  };

  if (test) {
    test.trace = trace;
  } else {
    traces.unshift(trace);
    prune();
  }
  active.set(event, { trace, start: performance.now() });
  const member = select === 'member.add' ? '成员入群' : select === 'member.remove' ? '成员退群' : '';

  step(event, '接收', member || (event['IsAtMe'] ? '收到消息，已提及机器人' : '收到消息'));
}
export const tracing = (event: object) => active.has(event);
export function step(event: object, stage: string, detail: string, app?: string, kind: TraceStep['kind'] = 'info') {
  const run = active.get(event);

  if (!run) {
    return;
  }
  const { trace, start } = run;

  trace.duration = Number((performance.now() - start).toFixed(2));
  const last = trace.steps.at(-1);

  if (last?.stage === stage && last.app === app && last.detail === detail && last.kind === kind) {
    return;
  }
  if (trace.steps.length >= 120) {
    trace.steps.splice(60, 1);
  }
  trace.steps.push({ at: trace.duration, stage, detail: detail.slice(0, 180), app: app?.slice(0, 120), kind });
}
export function finishTrace(event: object, reason: string) {
  const trace = active.get(event)?.trace;

  if (!trace) {
    return;
  }
  trace.reason = reason;
  step(
    event,
    '结束',
    { completed: '分发完成', filtered: '消息被过滤', consumed: '处理器已结束分发', error: '处理异常' }[reason] ?? reason,
    undefined,
    reason === 'error' ? 'error' : 'info'
  );
}
export function delivery(event: object, status: 'attempt' | 'ok' | 'failed', app?: string, code?: number) {
  const trace = active.get(event)?.trace;

  if (!trace) {
    return;
  }
  trace.attempted = true;
  if (status === 'ok') {
    trace.delivered = true;
  }
  step(
    event,
    '发送',
    status === 'attempt'
      ? '尝试发送'
      : status === 'ok'
      ? trace.mode === 'test'
        ? '模拟发送成功'
        : '平台返回成功'
      : Number.isInteger(code)
      ? '发送失败，平台返回码 ' + code
      : '发送失败',
    app,
    status === 'failed' ? 'error' : status === 'ok' ? 'success' : 'info'
  );
}
export function explain(t: MessageTrace) {
  if (t.delivered) {
    return t.mode === 'test' ? '已生成模拟回复' : '已收到发送成功回执';
  }
  const last = [...t.steps].reverse();
  const cause =
    last.find(s => s.kind === 'error' && s.stage !== '结束') ?? last.find(s => ['deny', 'probe'].includes(s.kind) && !(s.app && s.stage === '访问策略'));

  if (cause) {
    return (cause.app ? cause.app + ' · ' : '') + cause.detail;
  }
  if (t.attempted) {
    return '已尝试发送，尚未收到成功回执';
  }
  if (!t.reason) {
    return Date.now() - t.time > 10000 ? '超过 10 秒未结束，请检查最后一个处理器' : '正在分发';
  }
  if (t.reason === 'consumed') {
    return (last.find(s => s.app)?.app ?? '处理器') + ' 结束了分发，未发送消息';
  }
  if (t.reason === 'error') {
    return '处理器发生异常';
  }
  if (t.reason === 'filtered') {
    return '消息在分发前被过滤';
  }

  const skipped = last.find(s => s.stage === '访问策略' && s.app);

  if (skipped) {
    return '没有处理器回复，访问策略跳过了 ' + skipped.app;
  }

  return '没有处理器回复，请检查触发词、前缀和会话范围';
}

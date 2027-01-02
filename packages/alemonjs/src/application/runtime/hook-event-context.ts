import { recordPluginError } from './plugin-errors.js';
import { recordReply } from './console/account-health.js';
import { setLogTrace } from '../../common/recent-logs.js';
import { currentTraceId, endTrace, traceStep } from './console/traces.js';
import { borrowEventMounts, withEventMounts, withoutEventMounts } from './event-mounts.js';
import { borrowMediaEvent, withoutMediaEvent } from '../../common/media-event.js';
import { countMessage, countSent } from './console/metrics.js';
import { currentAppContext, withAppContext } from './app-context.js';
import { runtimeExecution, trackRuntimeTask } from '../../common/runtime-scope.js';
import { ImportContext } from '../../common/import-context.js';
import { performance } from 'node:perf_hooks';
import { getConfigValue } from '../../common/config.js';
import { ResultCode } from '../../common/variable.js';
import { Result } from '../../common/index.js';
import { EventErrorPhase, EventKeys, Events, EventTraceReason } from '../../types/index.js';
import { dispatchEventFinished } from './lifecycle-callbacks.js';

type EventTrace<T extends EventKeys = EventKeys> = {
  select: T;
  startTime: number;
  ended: boolean;
  cleanups: Set<() => void>;
  finish: (reason: EventTraceReason) => void;
};

type EventContext<T extends EventKeys = EventKeys> = {
  event: Events[T];
  next?: (...args: boolean[]) => unknown;
  trace?: EventTrace<T>;
  appName?: string;
  phase?: EventErrorPhase;
};

const eventStore = new ImportContext<EventContext>();

setLogTrace(() => currentTraceId(eventStore.getStore()?.event));

export const borrowImportContext = <R>(run: () => R): R => (
  runtimeExecution.borrow(() => borrowMediaEvent(() => borrowEventMounts(() => eventStore.borrow(run))))
);

/** Internal background boundary: never carry a message, next callback or event trace. */
export const withoutEventContext = <R>(runner: () => R): R => withoutMediaEvent(() => withoutEventMounts(() => eventStore.run(undefined, runner)));

const shouldShowLog = <T extends EventKeys>(event: Events[T]) => {
  const value = getConfigValue() ?? {};

  if (Array.isArray(value?.logs?.channel_id)) {
    const channelIds = value.logs.channel_id;

    return channelIds.length > 0 && channelIds.includes(event['ChannelId']);
  }

  return true;
};

const createLogData = <T extends EventKeys>(event: Events[T], select: T, reason: EventTraceReason, duration: number) => {
  const log: {
    [key: string]: string | number | boolean;
  } = {
    Name: select,
    reason,
    duration
  };

  for (const key in event) {
    if (Object.prototype.hasOwnProperty.call(event, key)) {
      const value = event[key];

      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        log[key] = value;
      }
    }
  }

  return log;
};

const createLogText = <T extends EventKeys>(event: Events[T], select: T, reason: EventTraceReason, duration: number) => {
  const parts = [`[Name:${select}]`, `[Reason:${reason}]`, `[Duration:${duration}ms]`];
  const fields = ['GuildId', 'ChannelId', 'UserKey', 'UserId', 'MessageId', 'MessageText'] as const;

  for (const f of fields) {
    const v = event[f];

    if (typeof v === 'string' && v !== '') {
      parts.push(`[${f}:${v}]`);
    }
  }

  return parts.join('');
};

const createEventTrace = <T extends EventKeys>(select: T): EventTrace<T> => {
  const trace: EventTrace<T> = {
    select,
    startTime: performance.now(),
    ended: false,
    cleanups: new Set(),
    finish(reason) {
      if (trace.ended) {
        return;
      }

      trace.ended = true;
      runtimeExecution.getStore()?.reasons.push(reason);
      for (const cleanup of trace.cleanups) {
        try {
          cleanup();
        } catch {
          // Cleanup failure must not prevent other resources from being released.
        }
      }
      trace.cleanups.clear();

      const store = eventStore.getStore();
      const event = store?.event as Events[T];
      const duration = Number((performance.now() - trace.startTime).toFixed(2));

      if (!event) {
        return;
      }

      if (select === 'message.create' || select === 'private.message.create') {
        recordReply(event);
        endTrace(event, reason);
        countMessage(duration, reason === 'error');
      }
      if (shouldShowLog(event)) {
        if (process.env.NODE_ENV === 'development') {
          logger.debug({
            code: ResultCode.Ok,
            message: 'event processor finished',
            data: createLogData(event, trace.select, reason, duration)
          });
        } else {
          logger.info(createLogText(event, trace.select, reason, duration));
        }
      }
      void trackRuntimeTask(
        dispatchEventFinished({
          event,
          name: trace.select,
          reason,
          duration,
          hasSendAttempted: event._sendAttempted === true || event._has_send_attempt === true,
          hasSendSucceeded: event._sendSucceeded === true || event._has_send_success === true,
          lastSendError: event._lastSendError ?? event._last_send_error ?? null
        })
      );
    }
  };

  return trace;
};

/**
 * 在当前异步调用链中绑定事件上下文。
 */
export const withEventContext = <T extends EventKeys, R>(
  event: Events[T],
  next: ((...args: boolean[]) => void) | ((...args: boolean[]) => Promise<void>),
  runner: () => R,
  options?: {
    appName?: string;
    phase?: EventErrorPhase;
  }
): R => {
  const current = eventStore.getStore();

  return withAppContext(options?.appName ?? current?.appName, () => eventStore.run(
      {
        event,
        next,
        trace: current?.trace as EventTrace<T> | undefined,
        appName: options?.appName ?? current?.appName,
        phase: options?.phase ?? current?.phase
      },
      runner
    )
  );
};

/**
 * 为当前消息处理创建一条带计时的上下文链。
 */
export const withProcessorTrace = <T extends EventKeys, R>(select: T, event: Events[T], runner: () => R): R => {
  const current = eventStore.getStore();

  return eventStore.run(
    {
      event,
      next: current?.next,
      trace: current?.trace ?? createEventTrace(select)
    },
    () => withEventMounts(runner, current?.event !== event)
  );
};

/**
 * 读取当前异步调用链中的事件上下文。
 */
export const getCurrentEvent = <T extends EventKeys>(): Events[T] | undefined => {
  return eventStore.getStore()?.event as Events[T] | undefined;
};

/**
 * 读取当前异步调用链中的 next 回调。
 */
export const getCurrentNext = (): ((...args: boolean[]) => void) | undefined => {
  return eventStore.getStore()?.next;
};

/**
 * 读取当前异步调用链中的 appName。
 */
export const getCurrentAppName = (): string | undefined => {
  const app = currentAppContext();

  return app ? app.name : eventStore.getStore()?.appName;
};

/**
 * 读取当前异步调用链中的错误阶段。
 */
export const getCurrentPhase = (): EventErrorPhase | undefined => {
  return eventStore.getStore()?.phase;
};

/**
 * 结束当前消息处理计时。
 */
export const finishCurrentTrace = (reason: EventTraceReason) => {
  eventStore.getStore()?.trace?.finish(reason);
};

const getTargetEvent = <T extends EventKeys>(event?: Events[T]) => {
  return event ?? (eventStore.getStore()?.event as Events[T] | undefined);
};

const setSendAttempted = <T extends EventKeys>(target: Events[T]) => {
  target._sendAttempted = true;
  target._has_send_attempt = true;
};

const setSendSucceeded = <T extends EventKeys>(target: Events[T]) => {
  target._sendSucceeded = true;
  target._has_send_success = true;
};

const setLastSendError = <T extends EventKeys>(target: Events[T], error: string | null) => {
  target._lastSendError = error;
  target._last_send_error = error;
};

/**
 * 标记当前事件至少尝试过一次消息发送。
 */
export const markEventSendAttempt = <T extends EventKeys>(event?: Events[T]) => {
  const target = getTargetEvent(event);

  if (!target) {
    return;
  }

  traceStep(target, '尝试发送');
  setSendAttempted(target);
};

/**
 * 标记当前事件至少成功发送过一次消息。
 */
export const markEventSendSuccess = <T extends EventKeys>(event?: Events[T]) => {
  const target = getTargetEvent(event);

  if (!target) {
    return;
  }

  setSendAttempted(target);
  traceStep(target, '发送成功回执', getCurrentAppName());
  countSent();
  setSendSucceeded(target);
  setLastSendError(target, null);
};

/**
 * 标记当前事件最近一次消息发送失败。
 */
export const markEventSendFailure = <T extends EventKeys>(error: unknown, event?: Events[T]) => {
  const target = getTargetEvent(event);

  if (!target) {
    return;
  }

  setSendAttempted(target);
  recordPluginError(getCurrentAppName(), 'delivery', error, target);
  traceStep(target, '发送失败回执');
  setLastSendError(target, error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown send error');
};

/**
 * 根据发送结果自动更新当前事件的发送状态。
 */
export const recordEventSendResults = <T extends EventKeys>(results: Result[], event?: Events[T]) => {
  markEventSendAttempt(event);

  if (Array.isArray(results) && results.some(item => item?.code === ResultCode.Ok)) {
    markEventSendSuccess(event);

    return;
  }

  const failed = Array.isArray(results) ? results.find(item => item?.code !== ResultCode.Ok) : undefined;

  if (failed?.message) {
    markEventSendFailure(failed.message, event);
  }
};

/** Register synchronous resource cleanup independently of log visibility. */
export const onCurrentEventFinished = (cleanup: () => void): boolean => {
  const trace = eventStore.getStore()?.trace;

  if (!trace || trace.ended) {
    cleanup();

    return false;
  }
  trace.cleanups.add(cleanup);

  return true;
};

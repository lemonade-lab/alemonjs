import { recordPluginError } from './plugin-errors.js';
import { isolatedTask, type TaskOptions } from './isolated-task.js';
import { AsyncResource } from 'node:async_hooks';
import { currentAppContext } from './app-context.js';
import {
  recordRuntimeError,
  scopedMap,
  runtimeNow,
  runtimeScope,
  runtimeExecution,
  trackRuntimeTask,
  runtimeSetTimeout as setTimeout,
  runtimeSetInterval as setInterval,
  runtimeClearTimeout as clearTimeout,
  runtimeClearInterval as clearInterval
} from '../../common/runtime-scope.js';
import { ScheduleId, ScheduleItem, ScheduleMap, ScheduleStatus, ScheduleCallback, CronExpression } from '../../types/schedule';
import { ResultCode } from '../../common/variable';
import { CronJob } from 'cron';

/**
 * 全局定时任务存储
 */
const scheduleMap: ScheduleMap = scopedMap();

// ============ 应用目录注册 (用于 stack-based 自动推断) ============

/**
 * appName -> mainDir 映射
 */
const appDirMap = scopedMap<string, string>();

/**
 * 注册应用目录，loadChild 加载时调用
 */
export const registerAppDir = (appName: string, mainDir: string) => {
  appDirMap.set(appName, mainDir);
};

/**
 * 注销应用目录，卸载时调用
 */
export const unregisterAppDir = (appName: string) => {
  appDirMap.delete(appName);
};

/**
 * 从 Error().stack 中提取调用者文件路径列表
 */
const extractCallerPaths = (): string[] => {
  const stack = new Error().stack;

  if (!stack) {
    return [];
  }

  const paths: string[] = [];
  // 匹配 file:///path 或 at /path 或 (path:line:col)
  const lineRegex = /(?:file:\/\/|\(|\s)(\/[^):]+)/g;
  let m: RegExpExecArray | null;

  while ((m = lineRegex.exec(stack)) !== null) {
    paths.push(m[1]);
  }

  return paths;
};

/**
 * 通过调用栈自动推断 appName
 * 遍历栈帧，找到第一个属于已注册应用目录的文件路径
 */
const resolveAppName = (): string => {
  const appName = currentAppContext()?.name ?? runtimeExecution.getStore()?.appName;

  if (appName) {
    return appName;
  }
  const callerPaths = extractCallerPaths();

  for (const filePath of callerPaths) {
    for (const [name, dir] of appDirMap) {
      if (filePath.startsWith(dir)) {
        return name;
      }
    }
  }

  return 'main';
};

/**
 * 生成唯一 ID
 */
const generateId = (): ScheduleId => {
  return runtimeNow().toString(36) + Math.random().toString(36).substring(2, 15);
};

/**
 * 安全执行回调
 */
type Run = { start: number; elapsed: number; outcome: string; reason?: string };
type Execution = {
  options?: TaskOptions;
  controller?: AbortController;
  failures?: number;
  pending?: Promise<void>;
  running: boolean;
  timeout: number;
  next?: number;
  skipped: number;
  history: Run[];
  invoke: ScheduleCallback;
};
const executions = new WeakMap<ScheduleItem, Execution>();
const completed = scopedMap<string, { id: string; appName?: string; type: string; history: Run[] }>();

function own(item: ScheduleItem) {
  scheduleMap.set(item.id, item);
  executions.set(item, {
    running: false,
    timeout: 0,
    next: item.ms === undefined ? undefined : runtimeNow() + item.ms,
    skipped: 0,
    history: [],
    // 隔离运行时由时钟为每次触发建立新执行上下文，不能绑定到已经结束的注册请求。
    invoke: runtimeScope.getStore() ? item.callback : AsyncResource.bind(item.callback)
  });
}
function safeInvoke(id: string, type: string, manual = false) {
  const item = scheduleMap.get(id);
  const state = item && executions.get(item);

  if (!state || (!manual && item.status !== 'active')) { return false; }
  if (!manual && item.ms) { state.next = runtimeNow() + item.ms; }
  if (state.running) {
    state.skipped++;

    return false;
  }
  state.running = true;
  const row: Run = { start: runtimeNow(), elapsed: 0, outcome: '执行中' };

  state.history.unshift(row);
  state.history.length = Math.min(20, state.history.length);
  const options = state.options;

  if (options) { state.controller = new AbortController(); }
  const deadline = state.timeout;
  const timer = deadline
    ? setTimeout(() => {
        row.elapsed = runtimeNow() - row.start;
        row.outcome = '超时，等待结束';
        state.controller?.abort(new Error('任务超时'));
      }, deadline)
    : undefined;
  const finish = (failed: boolean, error?: unknown) => {
    if (timer) { clearTimeout(timer); }
    row.elapsed = runtimeNow() - row.start;
    row.outcome = (row.outcome.startsWith('超时') || (deadline && row.elapsed >= deadline) ? '超时后' : '') + (failed ? '失败' : '成功');
    if (state.controller?.signal.aborted && !row.outcome.startsWith('超时')) { row.outcome = '已取消'; }
    state.controller = undefined;
    state.running = false;
    state.pending = undefined;
    if (row.outcome !== '已取消' && (failed || row.outcome.startsWith('超时'))) {
      recordPluginError(item.appName, 'schedule', error, undefined, row.outcome.startsWith('超时'));
    }
    state.failures = row.outcome === '已取消' ? state.failures ?? 0 : failed || row.outcome.startsWith('超时') ? (state.failures || 0) + 1 : 0;
    if (options?.pauseAfter && state.failures >= options.pauseAfter) { schedulePause(id); }
    if (failed) {
      row.reason = error instanceof Error ? error.name : '任务执行异常';
      logger.error({ code: ResultCode.Fail, message: 'Schedule ' + type + ' error [' + id + ']', data: error });
    }
  };

  try {
    const invoke = state.invoke;
    const result = invoke();

    if (result && typeof result.then === 'function') {
      state.pending = trackRuntimeTask(result).then(
        () => finish(false),
        err => finish(true, err)
      );
    } else { finish(false); }
  } catch (error) {
    recordRuntimeError(error);
    finish(true, error);
  }

  return true;
}
function completeTimeout(item: ScheduleItem) {
  const state = executions.get(item);

  if (state) { completed.set(item.id, { id: item.id, appName: item.appName, type: item.type, history: state.history }); }
  if (completed.size > 50) { completed.delete(completed.keys().next().value); }
  item.status = 'stopped';
  item._timer = null;
  scheduleMap.delete(item.id);
}
export function schedulePanel() {
  const tasks = scheduleList().map(row => {
    const item = scheduleMap.get(row.id);
    const state = executions.get(item);
    let next = state.next;

    if (row.type === 'cron' && item._timer) {
      try {
        next = (item._timer as CronJob).nextDate().toMillis();
      } catch {
        next = undefined;
      }
    }

    return {
      ...row,
      mode: state.options?.mode ?? 'main',
      label: state.options?.name,
      cancellable: !!state.controller,
      failures: state.failures || 0,
      timeout: state.timeout,
      skipped: state.skipped,
      running: state.running,
      history: state.history,
      next: row.status === 'active' ? next : undefined
    };
  });

  return { tasks, completed: [...completed.values()].reverse() };
}
export function controlSchedule(id: string, action: string, ms?: number) {
  const item = scheduleMap.get(id);

  if (!item) { return false; }
  const state = executions.get(item);

  if (action === 'abort' && state.controller && !state.controller.signal.aborted) {
    state.controller.abort();

    return true;
  }
  if (action === 'pause') { return schedulePause(id); }
  if (action === 'resume') { return scheduleResume(id); }
  if (action === 'timeout' && Number.isSafeInteger(ms) && ms >= 0 && ms <= 86400000) {
    state.timeout = ms;

    return true;
  }
  if (action !== 'run' || state.running) { return false; }
  if (item.type === 'timeout') { clearTimer(item); }
  const ran = safeInvoke(id, item.type, true);

  if (item.type === 'timeout') { completeTimeout(item); }

  return ran;
}

// ============ 核心 API ============

/**
 * 注册 interval 定时任务
 */
export const scheduleInterval = (callback: ScheduleCallback, ms: number, appName?: string): ScheduleId => {
  if (ms <= 0) {
    throw new Error('Interval ms must be greater than 0');
  }

  const resolvedApp = appName ?? resolveAppName();
  const id = generateId();
  const timer = setInterval(() => {
    safeInvoke(id, 'interval');
  }, ms);

  const item: ScheduleItem = {
    id,
    type: 'interval',
    status: 'active',
    callback,
    ms,
    _timer: timer,
    appName: resolvedApp,
    createdAt: runtimeNow()
  };

  own(item);

  return id;
};

/**
 * 注册 timeout 定时任务 (一次性)
 */
export const scheduleTimeout = (callback: ScheduleCallback, ms: number, appName?: string): ScheduleId => {
  if (ms < 0) {
    throw new Error('Timeout ms must be >= 0');
  }

  const resolvedApp = appName ?? resolveAppName();
  const id = generateId();
  const timer = setTimeout(() => {
    safeInvoke(id, 'timeout');

    const item = scheduleMap.get(id);

    if (item) { completeTimeout(item); }
  }, ms);

  const item: ScheduleItem = {
    id,
    type: 'timeout',
    status: 'active',
    callback,
    ms,
    _timer: timer,
    appName: resolvedApp,
    createdAt: runtimeNow()
  };

  own(item);

  return id;
};

/**
 * 注册 cron 定时任务 (基于 cron 库的 CronJob)
 */
export const scheduleCron = (expression: CronExpression, callback: ScheduleCallback, appName?: string): ScheduleId => {
  if (runtimeScope.getStore()?.timers) {
    throw new Error('Cron schedules require a real clock; use createTestApp({ clock: false })');
  }
  const resolvedApp = appName ?? resolveAppName();
  const id = generateId();

  const job = CronJob.from({
    cronTime: expression,
    onTick: () => {
      safeInvoke(id, 'cron');
    },
    start: true
  });

  const item: ScheduleItem = {
    id,
    type: 'cron',
    status: 'active',
    callback,
    cron: expression,
    _timer: job,
    appName: resolvedApp,
    createdAt: runtimeNow()
  };

  own(item);

  return id;
};

/**
 * 清除定时器
 */
const clearTimer = (item: ScheduleItem) => {
  if (item._timer === null || item._timer === undefined) {
    return;
  }

  if (item.type === 'cron') {
    void (item._timer as CronJob).stop();
  } else if (item.type === 'interval') {
    clearInterval(item._timer);
  } else {
    clearTimeout(item._timer);
  }

  item._timer = null;
};

/**
 * 暂停定时任务
 */
export const schedulePause = (id: ScheduleId): boolean => {
  const item = scheduleMap.get(id);

  if (item?.status !== 'active') {
    return false;
  }

  const state = executions.get(item);

  if (item.type === 'timeout') { state.next = Math.max(0, state.next - runtimeNow()); }
  clearTimer(item);
  item.status = 'paused';

  return true;
};

/**
 * 恢复定时任务
 */
export const scheduleResume = (id: ScheduleId): boolean => {
  const item = scheduleMap.get(id);

  if (item?.status !== 'paused') {
    return false;
  }

  const state = executions.get(item);

  if (item.type === 'timeout') {
    const delay = state.next;

    state.next = runtimeNow() + delay;
    item.status = 'active';
    item._timer = setTimeout(() => {
      safeInvoke(id, item.type);
      completeTimeout(item);
    }, delay);

    return true;
  }
  if (item.type === 'interval' && item.ms) {
    state.next = runtimeNow() + item.ms;
    item._timer = setInterval(() => {
      safeInvoke(id, 'interval');
    }, item.ms);
    item.status = 'active';

    return true;
  }

  if (item.type === 'cron' && item.cron) {
    const job = CronJob.from({
      cronTime: item.cron,
      onTick: () => {
        safeInvoke(id, 'cron');
      },
      start: true
    });

    item._timer = job;
    item.status = 'active';

    return true;
  }

  return false;
};

/**
 * 取消定时任务
 */
export const scheduleCancel = (id: ScheduleId): boolean => {
  const item = scheduleMap.get(id);

  if (!item) {
    return false;
  }

  executions.get(item)?.controller?.abort();
  clearTimer(item);
  item.status = 'stopped';
  scheduleMap.delete(id);

  return true;
};

/**
 * 按应用名取消所有定时任务
 */
export const scheduleCancelByApp = (appName: string): number => {
  let count = 0;

  for (const [id, item] of scheduleMap) {
    if (item.appName === appName) {
      scheduleCancel(id);
      count++;
    }
  }

  return count;
};

/**
 * 取消所有定时任务
 */
export const scheduleCancelAll = (): number => {
  let count = 0;

  for (const [id] of scheduleMap) {
    scheduleCancel(id);
    count++;
  }

  return count;
};

/**
 * 获取所有定时任务列表
 */
export const scheduleList = (
  appName?: string
): Array<{
  id: ScheduleId;
  type: ScheduleItem['type'];
  status: ScheduleStatus;
  ms?: number;
  cron?: string;
  appName?: string;
  createdAt: number;
}> => {
  const result: Array<{
    id: ScheduleId;
    type: ScheduleItem['type'];
    status: ScheduleStatus;
    ms?: number;
    cron?: string;
    appName?: string;
    createdAt: number;
  }> = [];

  for (const [, item] of scheduleMap) {
    if (appName && item.appName !== appName) {
      continue;
    }

    result.push({
      id: item.id,
      type: item.type,
      status: item.status,
      ms: item.ms,
      cron: item.cron,
      appName: item.appName,
      createdAt: item.createdAt
    });
  }

  return result;
};

export function scheduleTask(options: TaskOptions) {
  const opt = { ...options };

  if (!opt.name || !['worker', 'process', 'main'].includes(opt.mode) || [opt.intervalMs, opt.cron].filter(v => v !== undefined).length !== 1) { throw Error('请指定任务名和一种调度规则'); }
  if (opt.intervalMs !== undefined && (!Number.isInteger(opt.intervalMs) || opt.intervalMs <= 0 || opt.intervalMs > 2147483647)) { throw Error('无效的调度间隔'); }
  for (const n of [opt.timeout ?? 0, opt.graceMs ?? 0, opt.retries ?? 0, opt.pauseAfter ?? 0]) { if (!Number.isSafeInteger(n) || n < 0 || n > 86400000) { throw Error('无效任务选项'); } }
  if (opt.retries && (!opt.idempotent || opt.retries > 3)) { throw Error('只可重试明确声明幂等的任务，最多三次'); }
  if (opt.mode !== 'main' && runtimeScope.getStore()) { throw Error('离线测试禁止启动隔离任务'); }
  const callback = async () => {
    const signal = state.controller.signal;

    for (let n = 0; ; n++) {
      signal.throwIfAborted();
      try {
        if (opt.mode === 'main') { await opt.handler({ signal }); } else { await isolatedTask(opt, signal); }

        return;
      } catch (error) {
        if (signal.aborted || n >= (opt.retries ?? 0)) { throw error; }
      }
    }
  };
  const id = opt.cron !== undefined ? scheduleCron(opt.cron, callback) : scheduleInterval(callback, opt.intervalMs);

  const state = executions.get(scheduleMap.get(id));

  state.options = opt;
  state.timeout = opt.timeout ?? (opt.mode === 'main' ? 0 : 30000);

  return id;
}
export function drainTasks(name: string) {
  const pending: Promise<void>[] = [];

  for (const item of scheduleMap.values()) {
    if (item.appName === name) {
      const state = executions.get(item);

      if (state?.options && state.pending !== undefined) { pending.push(state.pending); }
    }
  }
  scheduleCancelByApp(name);

  return Promise.allSettled(pending);
}

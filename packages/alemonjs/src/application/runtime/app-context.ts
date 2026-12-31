import { setLogOwner } from '../../common/recent-logs.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { getAppGeneration, retainGeneration } from './load-modules/app-import.js';
import { observeResult } from './generation-promises.js';

// 插件身份独立于聊天事件：生命周期不需要伪造 event 或 next。
type AppContext = { name?: string; generation?: string };
const appContext = new AsyncLocalStorage<AppContext>();

export function withAppContext<T>(name: string | undefined, runner: () => T): T {
  const generation = name ? getAppGeneration(name) : undefined;

  return runAppContext({ name, generation }, runner, retainGeneration(generation));
}

export function runAppContext<T>(context: AppContext, runner: () => T, release?: () => void): T {
  if (!release) {
    return appContext.run(context, runner);
  }
  try {
    return appContext.run(context, () => observeResult(runner, release, context.generation));
  } catch (error) {
    release();
    throw error;
  }
}

export function currentAppContext(): AppContext | undefined {
  return appContext.getStore();
}

setLogOwner(() => currentAppContext()?.name);

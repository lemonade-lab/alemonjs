import { countHandler } from './console/metrics.js';
import { step } from './console/diagnostics.js';
import { trackRuntimeTask } from '../../common/runtime-scope.js';
import { showErrorModule } from '../../common/index.js';
import { finishCurrentTrace, withEventContext } from './hook-event-context';
import { dispatchEventError } from './event-error';
import type { EventErrorPhase } from '../../types/index.js';

export const createCallHandler = valueEvent => {
  // 开始处理 handler
  const callHandler = (
    currents,
    nextEvent,
    meta?: {
      appName?: string;
      phase?: EventErrorPhase;
    }
  ) => {
    let index = 0;
    let isClose = false;
    let isNext = false;

    const start = async () => {
      if (index >= currents.length) {
        return;
      }
      if (isNext) {
        return;
      }
      if (isClose) {
        return;
      }

      const started = performance.now();

      try {
        step(valueEvent, meta?.phase ?? '处理器', '进入处理器', meta?.appName);
        // 统一使用 await，无需区分同步/异步函数
        const nextFn = (...cns: boolean[]) => {
          step(valueEvent, meta?.phase ?? '处理器', cns[0] ? 'next(true) 跳过当前阶段' : 'next() 放行', meta?.appName);
          isNext = true;
          nextEvent(...cns);
        };
        const res = await withEventContext(valueEvent, nextFn, () => currents[index](valueEvent, nextFn), {
          appName: meta?.appName,
          phase: meta?.phase
        });

        countHandler(meta?.appName, performance.now() - started, false);
        // return true → 局部中间件放行，继续执行 children handler
        // return void/false → 处理完毕或拦截，停止当前链
        if (res !== true) {
          if (!isNext) {
            step(valueEvent, meta?.phase ?? '处理器', '未调用 next，结束分发', meta?.appName);
            finishCurrentTrace('consumed');

            return;
          }

          isClose = true;
        }
      } catch (err) {
        countHandler(meta?.appName, performance.now() - started, true);
        step(valueEvent, meta?.phase ?? '处理器', '处理器抛出异常', meta?.appName, 'error');
        finishCurrentTrace('error');
        const shouldContinue =
          meta?.appName && meta?.phase
            ? await dispatchEventError({
                event: valueEvent,
                error: err,
                appName: meta.appName,
                phase: meta.phase
              })
            : false;

        showErrorModule(err);

        if (shouldContinue) {
          nextEvent();

          return;
        }

        return;
      }

      ++index;
      void trackRuntimeTask(start());
    };

    void trackRuntimeTask(start());
  };

  return callHandler;
};

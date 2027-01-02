import { pluginAdmission, maintenanceReply, enterHandler } from './console/traffic.js';
import { traceStep } from './console/traces.js';
import { AsyncResource } from 'node:async_hooks';
import { isEventMountCurrent } from './event-mounts.js';
import { countHandler } from './console/metrics.js';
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
      notifyMaintenance?: () => boolean;
      appName?: string;
      phase?: EventErrorPhase;
      report?: (outcome: 'completed' | 'failed') => void;
    }
  ) => {
    let index = 0;
    let advanced = false;
    // 外部回调也必须恢复原消息的挂载快照、运行时和任务跟踪上下文。
    const advance = AsyncResource.bind((...flags: boolean[]) => {
      if (advanced) {
        return;
      }
      advanced = true;
      nextEvent(...flags);
    });

    const start = async () => {
      if (index >= currents.length || advanced) {
        return;
      }
      if (!isEventMountCurrent(meta?.appName)) {
        advance();

        return;
      }
      const reason = pluginAdmission(valueEvent, meta?.appName);

      if (reason) {
        traceStep(valueEvent, reason, meta?.appName);
        if (reason === '维护中' && meta?.notifyMaintenance?.()) { await maintenanceReply(valueEvent).catch(() => {}); }
        advance();

        return;
      }
      const release = enterHandler(meta?.appName);

      traceStep(valueEvent, '进入处理器', meta?.appName);
      const started = performance.now();
      const owner = index;
      const nextFn = (...flags: boolean[]) => {
        if (owner === index && !advanced) {
          advance(...flags);
        }
      };

      try {
        const res = await withEventContext(valueEvent, nextFn, () => currents[index](valueEvent, nextFn), {
          appName: meta?.appName,
          phase: meta?.phase
        });

        if (advanced || res !== true || owner === currents.length - 1) { meta?.report?.('completed'); }
        countHandler(meta?.appName, performance.now() - started, false);
        // return true → 局部中间件放行，继续执行 children handler
        // return void/false → 处理完毕或拦截，停止当前链
        if (res !== true) {
          if (!advanced) {
            finishCurrentTrace('consumed');
          }

          return;
        }
      } catch (err) {
        // 异常策略接管后，旧处理器保存的 next 不再有效。
        ++index;
        meta?.report?.('failed');
        countHandler(meta?.appName, performance.now() - started, true);
        if (!isEventMountCurrent(meta?.appName)) {
          advance();

          return;
        }
        finishCurrentTrace('error');
        const shouldContinue
          = meta?.appName && meta?.phase
            ? await dispatchEventError({
                event: valueEvent,
                error: err,
                appName: meta.appName,
                phase: meta.phase
              })
            : false;

        showErrorModule(err);

        if (shouldContinue) {
          advance();
        }

        return;
      } finally {
        release?.();
      }

      ++index;
      void trackRuntimeTask(start());
    };

    void trackRuntimeTask(start());
  };

  return callHandler;
};

import { AsyncResource } from 'node:async_hooks';
import { isEventMountCurrent } from './event-mounts.js';
import { trackRuntimeTask } from '../../common/runtime-scope.js';
/**
 * @fileoverview 观察者
 * @module processor
 * @author ningmengchongshui
 */
import { Next, Events, EventCycleEnum, EventKeys } from '../../types/index.js';
import { showErrorModule } from '../../common/index.js';
import { getSubscribeList, isRuntimeAppEventReady } from './store';
import { SubscribeStatus } from './subscribe-status.js';
import { finishCurrentTrace, withEventContext } from './hook-event-context';
import { dispatchEventError } from './event-error';
import { skipConfiguredEvent } from './event-access.js';

/**
 * 处理订阅
 * @param valueEvent
 * @param select
 * @param next
 * @param choose
 */
export const expendSubscribe = <T extends EventKeys>(valueEvent: Events[T], select: T, next: Next, choose: EventCycleEnum) => {
  const subListValue = getSubscribeList(choose, select);

  subListValue.resetCursor();

  /**
   * 观察者下一步
   * @returns
   */
  const nextObserver: Next = (cn?: boolean, ...cns: boolean[]) => {
    if (cn) {
      next(...cns);

      return;
    }

    const item = subListValue.popNext(); // 弹出下一个节点

    // 这里代表没有 下一个节点，应该进入下一个周期
    if (!item) {
      // 下一个节点
      nextObserver(true);

      return;
    }

    const selects = item.data.selects; // 订阅的 selects
    const ID = item.data.id; // 订阅的 ID

    // 查看是否激活，如果不激活，移除并继续下一个
    if (item.data.status === SubscribeStatus.paused) {
      subListValue.removeCurrent(); // 移除当前节点
      // 下一个节点
      nextObserver();

      return;
    }

    if ((item.data.appName && !isRuntimeAppEventReady(item.data.appName)) || skipConfiguredEvent(select, valueEvent, item.data.appName)) {
      nextObserver();

      return;
    }

    // 检查 keys
    for (const key in item.data.keys) {
      // 只要发现不符合的，就继续
      if (item.data.keys[key] !== valueEvent[key]) {
        // 下一个节点
        nextObserver();

        return;
      }
    }

    // 恢复（循环替代递归 — 避免深链表栈溢出风险）
    const onActive = () => {
      for (const select of selects) {
        const subListVal = getSubscribeList(choose, select);

        subListVal.forEach(node => {
          if (node.data.id === ID) {
            node.data.status = SubscribeStatus.active;

            return true; // break
          }
        });
      }
    };

    const onPaused = () => {
      for (const select of selects) {
        const subListVal = getSubscribeList(choose, select);

        subListVal.forEach(node => {
          if (node.data.id === ID) {
            node.data.status = SubscribeStatus.paused;

            return true; // break
          }
        });
      }
    };

    // 订阅是执行则销毁
    onPaused();

    let isContinue = false;

    const advance: Next = (...flags) => {
      if (!isContinue) {
        isContinue = true;
        nextObserver(...flags);
      }
    };

    // 兼容订阅语义：无参数只恢复订阅，首参为 true 才推进。
    const Continue: Next = AsyncResource.bind((cn?: boolean, ...cns: boolean[]) => {
      if (isContinue) {
        return;
      }
      if (isEventMountCurrent(item.data.appName)) {
        onActive();
      }
      if (cn) {
        advance(...cns);
      }
    });

    try {
      const result = withEventContext(valueEvent, Continue, () => item.data.current(valueEvent, Continue), {
        appName: item.data.appName,
        phase: 'subscribe'
      });

      if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
        void trackRuntimeTask(
          Promise.resolve(result).then(
            () => {
              if (!isContinue) {
                finishCurrentTrace('consumed');
              }
            },
            async error => {
              finishCurrentTrace('error');
              const shouldContinue =
                typeof item.data.appName === 'string'
                  ? await dispatchEventError({
                      event: valueEvent,
                      error,
                      appName: item.data.appName,
                      phase: 'subscribe'
                    })
                  : false;

              showErrorModule(error);

              if (shouldContinue) {
                advance(true);
              }
            }
          )
        );

        return;
      }

      if (!isContinue) {
        finishCurrentTrace('consumed');
      }
    } catch (error) {
      finishCurrentTrace('error');
      void trackRuntimeTask(
        (async () => {
          const shouldContinue =
            typeof item.data.appName === 'string'
              ? await dispatchEventError({
                  event: valueEvent,
                  error,
                  appName: item.data.appName,
                  phase: 'subscribe'
                })
              : false;

          showErrorModule(error);

          if (shouldContinue) {
            advance(true);
          }
        })()
      );
    }
  };

  // 先从观察者开始
  nextObserver();
};

/**
 *
 * @param valueEvent
 * @param select
 * @param next
 */
export const expendSubscribeCreate = <T extends EventKeys>(valueEvent: Events[T], select: T, next: Next) => {
  expendSubscribe(valueEvent, select, next, 'create');
};

/**
 *
 * @param valueEvent
 * @param select
 * @param next
 */
export const expendSubscribeMount = <T extends EventKeys>(valueEvent: Events[T], select: T, next: Next) => {
  expendSubscribe(valueEvent, select, next, 'mount');
};

/**
 *
 * @param valueEvent
 * @param select
 * @param next
 */
export const expendSubscribeUnmount = <T extends EventKeys>(valueEvent: Events[T], select: T, next: Next) => {
  expendSubscribe(valueEvent, select, next, 'unmount');
};

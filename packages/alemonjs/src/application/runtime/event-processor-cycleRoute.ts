import { aliasText, beginCommand, matchedPath, priorityRoutes } from './console/command-controls.js';
import { reportCommand } from './lifecycle-callbacks.js';
import { isEventMountCurrent } from './event-mounts.js';
import { commandId, denied } from './console/permission.js';
import { trackRuntimeTask } from '../../common/runtime-scope.js';
import { Next, Events, EventKeys, ResponseRoute } from '../../types/index.js';
import { EventMessageText } from '../../common/variable.js';
import { showErrorModule } from '../../common/index.js';
import { matchesEventText } from './event-regexp.js';
import { dispatchEventError } from './event-error';
import { skipConfiguredEvent } from './event-access.js';

// 缓存 AsyncFunction 构造函数 — 避免每次调用创建匿名 async 函数
const AsyncFunction = (async () => {}).constructor;

function isAsyncFunction(fn) {
  return fn instanceof AsyncFunction;
}

function isFunction(value) {
  return isAsyncFunction(value) || typeof value === 'function' || value instanceof Function;
}

/**
 * 创建路由处理调用函数
 * @param valueEvent
 * @param select
 * @param nextCycle
 * @param callHandler
 * @returns
 */
export const createRouteProcessChildren = <T extends EventKeys>(
  valueEvent: Events[T],
  select: T,
  nextCycle: Next,
  callHandler: (
    currents: any,
    nextEvent: any,
    meta?: {
      notifyMaintenance?: () => boolean;
      appName?: string;
      phase?: 'route';
      report?: (outcome: 'completed' | 'failed') => void;
    }
  ) => void,
  phase: 'route',
  middleware = false
) => {
  // handler 执行结果缓存 — 同一个 handler 在一次事件中只执行一次
  const handlerResultCache = new Map<() => any, { matched: boolean; currents: any[] }>();

  /**
   * 链表节点 — 替代 concat 数组，每层只创建 O(1) 节点
   */
  interface HandlerNode {
    handler: () => any;
    prev: HandlerNode | null;
  }

  /** 从链表尾部回溯收集所有 handler（返回按根→叶顺序） */
  const collectHandlers = (tail: HandlerNode): Array<() => any> => {
    const result: Array<() => any> = [];
    let node: HandlerNode | null = tail;

    while (node) {
      result.push(node.handler);
      node = node.prev;
    }
    result.reverse();

    return result;
  };

  /**
   * 执行 handler 并缓存结果，已缓存则直接返回
   */
  const resolveHandler = async (handler: () => any): Promise<{ matched: boolean; currents: any[] }> => {
    if (handlerResultCache.has(handler)) {
      return handlerResultCache.get(handler);
    }

    const app = await handler();
    const result: { matched: boolean; currents: any[] } = { matched: true, currents: [] };

    if (isFunction(app)) {
      result.currents.push(app);
    } else {
      const selects = Array.isArray(app.select) ? app.select : [app.select];

      if (!selects.includes(select)) {
        result.matched = false;
      } else {
        const items = Array.isArray(app.current) ? app.current : [app.current];

        result.currents.push(...items);
      }
    }

    handlerResultCache.set(handler, result);

    return result;
  };

  // 开始处理 handler
  const processChildren = (nodes: ResponseRoute[], pendingTail: HandlerNode | null, next: () => Promise<void> | void) => {
    if (!nodes || nodes.length === 0) {
      void trackRuntimeTask(next());

      return;
    }

    if (!middleware) { nodes = priorityRoutes(nodes, valueEvent); }
    let idx = 0;

    const nextNode = async () => {
      idx++;
      if (idx > nodes.length) {
        void trackRuntimeTask(next());

        return;
      }
      const node = nodes[idx - 1];

      if (skipConfiguredEvent(select, valueEvent, node.appName)) {
        void trackRuntimeTask(nextNode());

        return;
      }

      if (node.platform && ![node.platform].flat().includes(valueEvent.Platform)) {
        void trackRuntimeTask(nextNode());

        return;
      }

      // selects 匹配（如果有） — O(n) includes，通常 n 很小
      if (node?.selects) {
        const selects = Array.isArray(node.selects) ? node.selects : [node.selects];

        if (!selects.includes(select)) {
          void trackRuntimeTask(nextNode());

          return;
        }
      }

      // 文本匹配（按性能从高到低：exact > prefix > regular）
      if (EventMessageText.includes(select)) {
        const original: string = valueEvent['MessageText'] ?? '';
        const text
          = middleware || node.regular ? original : aliasText(node.appName, original, node.exact !== undefined ? 'exact' : 'prefix', node.exact ?? node.prefix);

        // 精确匹配（最快，O(1) 字符串比较）
        if (node.exact !== undefined) {
          if (text !== node.exact) {
            void trackRuntimeTask(nextNode());

            return;
          }
        }

        // 前缀匹配（快，O(n) startsWith）
        if (node.prefix !== undefined) {
          if (!text.startsWith(node.prefix)) {
            void trackRuntimeTask(nextNode());

            return;
          }
        }

        // 正则匹配（使用缓存，避免每条消息重编译）
        if (node.regular) {
          if (!matchesEventText(node.regular, text)) {
            void trackRuntimeTask(nextNode());

            return;
          }
        }
      }

      const pattern = node.exact ?? node.prefix ?? node.regular?.toString();

      const kind = node.exact !== undefined ? 'exact' : node.prefix !== undefined ? 'prefix' : 'regular';
      const report
        = pattern && !middleware && !node[Symbol.for('alemonjs.console.routes')]
          ? (outcome: 'completed' | 'failed' | 'denied') => reportCommand(valueEvent, select, node.appName, kind, pattern, outcome)
          : undefined;

      if (pattern && !middleware) {
        if (denied(valueEvent, node.appName, commandId(node.appName, kind, pattern)) || !beginCommand(valueEvent, commandId(node.appName, kind, pattern))) {
          report?.('denied');
          void trackRuntimeTask(nextNode());

          return;
        }
      }

      // 无 handler，继续下一个节点
      if (!node.handler) {
        void trackRuntimeTask(nextNode());

        return;
      }

      // 当前节点的链表节点 — O(1), 无数组拷贝
      const currentNode: HandlerNode = { handler: node.handler, prev: pendingTail };

      // 有 children → 不执行 handler，只挂链表，递归下去
      if (node.children && node.children.length > 0) {
        processChildren(node.children, currentNode, () => {
          void trackRuntimeTask(nextNode());
        });

        return;
      }

      // 叶子节点 → 从链表收集全部 handler 并执行
      try {
        const allHandlers = collectHandlers(currentNode);
        const allCurrents: any[] = [];

        for (const h of allHandlers) {
          const result = await resolveHandler(h);

          if (!isEventMountCurrent(node.appName) || !result.matched) {
            // handler 的 select 不匹配 → 整条路径无效
            void trackRuntimeTask(nextNode());

            return;
          }

          allCurrents.push(...result.currents);
        }

        callHandler(
          allCurrents,
          (cn, ...cns) => {
            if (cn) {
              nextCycle(true, ...cns);

              return;
            }
            void trackRuntimeTask(nextNode());
          },
          {
            appName: node.appName,
            notifyMaintenance: () => !middleware && Boolean(report || matchedPath(node, valueEvent)),
            report,
            phase
          }
        );
      } catch (err) {
        report?.('failed');
        if (!isEventMountCurrent(node.appName)) {
          void trackRuntimeTask(nextNode());

          return;
        }
        const shouldContinue
          = typeof node.appName === 'string'
            ? await dispatchEventError({
                event: valueEvent,
                error: err,
                appName: node.appName,
                phase
              })
            : false;

        showErrorModule(err);

        if (shouldContinue) {
          // 异常时显式允许继续，才推进后续节点
          void trackRuntimeTask(nextNode());
        }
      }
    };

    void trackRuntimeTask(nextNode());
  };

  return (nodes: ResponseRoute[], _pending: any[], next: () => Promise<void> | void) => {
    processChildren(nodes, null, next);
  };
};

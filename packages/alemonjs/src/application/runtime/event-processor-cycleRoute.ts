import { commandId, denied } from './console/permission.js';
import { step, simulation } from './console/diagnostics.js';
import { withAppContext } from './app-context.js';
import { trackRuntimeTask } from '../../common/runtime-scope.js';
import { Next, Events, EventKeys, ResponseRoute } from '../../types/index.js';
import { EventMessageText } from '../../common/variable.js';
import { showErrorModule } from '../../common/index.js';
import { getCachedRegExp } from '../../common/utils.js';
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
      appName?: string;
      phase?: 'route';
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

      const label = middleware ? '中间件路由' : '应用路由';

      if (node.platform && ![node.platform].flat().includes(valueEvent.Platform)) {
        step(valueEvent, label, '平台不匹配', node.appName, 'skip');
        void trackRuntimeTask(nextNode());

        return;
      }

      // selects 匹配（如果有） — O(n) includes，通常 n 很小
      if (node?.selects) {
        const selects = Array.isArray(node.selects) ? node.selects : [node.selects];

        if (!selects.includes(select)) {
          step(valueEvent, label, '事件类型不匹配', node.appName, 'skip');
          void trackRuntimeTask(nextNode());

          return;
        }
      }

      // 文本匹配（按性能从高到低：exact > prefix > regular）
      if (EventMessageText.includes(select)) {
        const text: string = valueEvent['MessageText'] ?? '';

        // 精确匹配（最快，O(1) 字符串比较）
        if (node.exact !== undefined) {
          if (text !== node.exact) {
            step(valueEvent, label, '精确匹配未命中', node.appName, 'skip');
            void trackRuntimeTask(nextNode());

            return;
          }
        }

        // 前缀匹配（快，O(n) startsWith）
        if (node.prefix !== undefined) {
          if (!text.startsWith(node.prefix)) {
            step(valueEvent, label, '前缀不匹配', node.appName, 'skip');
            void trackRuntimeTask(nextNode());

            return;
          }
        }

        // 正则匹配（使用缓存，避免每条消息重编译）
        if (node.regular) {
          if (!getCachedRegExp(node.regular).test(text)) {
            step(valueEvent, label, '正则不匹配', node.appName, 'skip');
            void trackRuntimeTask(nextNode());

            return;
          }
        }
      }

      const pattern = node.exact ?? node.prefix ?? node.regular?.toString();

      if (pattern && !middleware) {
        const kind = node.exact !== undefined ? 'exact' : node.prefix !== undefined ? 'prefix' : 'regular';

        step(valueEvent, label, '匹配 ' + pattern, node.appName);
        if (denied(valueEvent, node.appName, commandId(node.appName, kind, pattern))) {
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

      const test = simulation.getStore();

      if (test && !test.execute.has(node.appName)) {
        const probe = node[Symbol.for('alemonjs.console.probe')];

        if (probe) {
          const match = withAppContext(node.appName, () => probe(valueEvent));

          if (match.matched) {
            const path = match.route.config.path;

            if (middleware || !denied(valueEvent, node.appName, commandId(node.appName, 'dsl', path))) {
              step(
                valueEvent,
                label,
                match.validation.valid ? '命中 ' + path + '，仅检查路由，未执行业务' : '命中 ' + path + '，指令参数校验失败',
                node.appName,
                match.validation.valid ? 'probe' : 'deny'
              );
            }
          } else {
            step(valueEvent, label, '指令或前缀不匹配', node.appName, 'skip');
          }
        } else if (pattern) {
          step(valueEvent, label, '命中 ' + pattern + '，仅检查路由，未执行业务', node.appName, 'probe');
        } else {
          step(valueEvent, label, '跳过未开放模拟的处理器', node.appName, 'skip');
        }
        void trackRuntimeTask(nextNode());

        return;
      }
      step(valueEvent, label, '准备加载处理器', node.appName);
      // 叶子节点 → 从链表收集全部 handler 并执行
      try {
        const allHandlers = collectHandlers(currentNode);
        const allCurrents: any[] = [];

        for (const h of allHandlers) {
          const result = await resolveHandler(h);

          if (!result.matched) {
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
            phase
          }
        );
      } catch (err) {
        step(valueEvent, label, '路由加载失败', node.appName, 'error');
        const shouldContinue =
          typeof node.appName === 'string'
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

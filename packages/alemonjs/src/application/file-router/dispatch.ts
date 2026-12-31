import { isEventMountCurrent } from '../runtime/event-mounts.js';
import { FileTreeView, type FileSource } from './storage.js';
import { trackRuntimeTask } from '../../common/runtime-scope.js';
import { Next, Events, Current, EventKeys, FileTreeNode, StoreResponseItem, OnResponseValue } from '../../types/index.js';
import { showErrorModule } from '../../common/utils.js';
import { matchesEventText } from '../runtime/event-regexp.js';
import { EventMessageText } from '../../common/variable.js';
import { dispatchEventError } from '../runtime/event-error';
import { getAppGeneration, importAppFile } from '../runtime/load-modules/app-import.js';
import { skipConfiguredEvent } from '../runtime/event-access.js';

type FileModule = {
  default: OnResponseValue<Current<EventKeys> | Current<EventKeys>[], EventKeys>;
  regular?: string | RegExp;
};

const moduleCache = new WeakMap<StoreResponseItem, FileModule>();

function matchesFile<T extends EventKeys>(app: FileModule, select: T, event: Events[T]): boolean {
  const selects = app?.default?.select;

  if (!app?.default?.current || !(Array.isArray(selects) ? selects.includes(select) : selects === select)) {
    return false;
  }

  return !EventMessageText.includes(select) || !app.regular || matchesEventText(app.regular, event['MessageText']);
}

const callHandlerFile = <T extends EventKeys>(
  valueEvent: Events[T],
  select: T,
  file: StoreResponseItem,
  nextStep: Next,
  callback: (app: FileModule) => void,
  phase: 'middleware' | 'response'
) => {
  if (skipConfiguredEvent(select, valueEvent, file.appName)) {
    nextStep();

    return;
  }

  const onError = async (error: Error) => {
    if (!isEventMountCurrent(file.appName)) {
      nextStep();

      return;
    }
    const shouldContinue = await dispatchEventError({ event: valueEvent, error, appName: file.appName, phase });

    showErrorModule(error);
    if (shouldContinue) {
      nextStep();
    }
  };

  try {
    const cached = moduleCache.get(file);

    if (cached) {
      // 未命中同步跳过，命中后保留异步边界，避免 next() 连续同步执行处理器。
      if (!matchesFile(cached, select, valueEvent)) {
        nextStep();

        return;
      }

      return Promise.resolve(cached)
        .then(app => (isEventMountCurrent(file.appName) ? callback(app) : nextStep()))
        .catch(onError);
    }

    return importAppFile(file.path, getAppGeneration(file.appName))
      .then(app => {
        if (!isEventMountCurrent(file.appName)) {
          nextStep();

          return;
        }
        moduleCache.set(file, app);
        if (matchesFile(app, select, valueEvent)) {
          callback(app);
        } else {
          nextStep();
        }
      })
      .catch(onError);
  } catch (error) {
    return onError(error);
  }
};

/**
 * @deprecated 已被 createFileTreeStep + MiddlewareTree 替代
 * 创建 next 处理函数（扁平数组版）
 * @param event
 * @param select
 */
export const createNextStep = <T extends EventKeys>(
  valueEvent: Events[T],
  select: T,
  next: Next,
  files: StoreResponseItem[],
  callHandler: (currents: any, nextEvent: any) => void
) => {
  // Legacy flat handlers consume the first next flag at this boundary.
  return createFileTreeStep(
    valueEvent,
    select,
    next,
    { files, children: new Map() },
    (currents, resume) => {
      if (currents.length) {
        callHandler(currents, (bubble, ...flags) => {
          if (bubble) {
            next(...flags);
          } else {
            resume();
          }
        });
      }
    },
    'response'
  );
};

function passGate(_event: unknown, next: Next) {
  next();

  return true;
}

// Preserve the original DFS order: one gate, then local files, then children in insertion order.
function* fileSteps(root: FileTreeNode): Generator<{ file: StoreResponseItem; gate: boolean }, void> {
  const stack = [root];

  while (stack.length) {
    const node = stack.pop();

    if (node.middleware?.path) {
      yield { file: node.middleware, gate: true };
    }
    for (const file of node.files) {
      if (file?.path) {
        yield { file, gate: false };
      }
    }
    if (node.children.size) {
      const children = Array.from(node.children.values());

      for (let index = children.length - 1; index >= 0; index--) {
        stack.push(children[index]);
      }
    }
  }
}

/**
 * 创建文件树版的 next 处理函数
 * 用树状 DFS 替代扁平遍历 + 运行时中间件查找，
 * 中间件在每个树层级只执行一次，不再重复
 */
export const createFileTreeStep = <T extends EventKeys>(
  valueEvent: Events[T],
  select: T,
  next: Next,
  root: FileTreeNode,
  callHandler: (
    currents: any,
    nextEvent: any,
    meta?: {
      appName?: string;
      phase?: 'middleware' | 'response';
    }
  ) => void,
  phase: 'middleware' | 'response'
) => {
  // 空树直接进入下一阶段，仍按原约定消费 next(true, ...flags) 的首个标记。
  if (!root.middleware && root.files.length === 0 && root.children.size === 0) {
    return (cn?: boolean, ...flags: boolean[]) => (cn ? next(...flags) : next());
  }

  const steps = fileSteps(root);
  let draining = false;
  let pending = false;
  let finished = false;

  // A cached miss resumes synchronously. Drain it in the same loop instead of nesting next().
  // Lazy imports and user handlers resume the iterator only when they actually call next.
  const resume: Next = (bubble, ...flags) => {
    if (finished) {
      return;
    }
    if (bubble) {
      finished = true;
      next(true, ...flags);

      return;
    }
    pending = true;
    if (draining) {
      return;
    }
    draining = true;
    try {
      while (pending && !finished) {
        pending = false;
        const step = steps.next();

        if (step.done === true) {
          finished = true;
          next();

          return;
        }
        const { file, gate } = step.value;

        void trackRuntimeTask(
          callHandlerFile(
            valueEvent,
            select,
            file,
            resume,
            app => {
              const current = app.default.current;
              const handlers = Array.isArray(current) ? current : [current];

              // Directory gates advance after all handlers return true, or an explicit next().
              const currents = gate ? handlers.concat(passGate) : handlers;

              callHandler(currents, resume, { appName: file.appName, phase });
            },
            gate ? 'middleware' : phase
          )
        );
      }
    } finally {
      draining = false;
    }
  };

  // 返回启动函数，供外部（路由系统）调用
  const startStep: Next = (cn, ...cns) => {
    if (cn) {
      next(...cns);

      return;
    }
    resume();
  };

  return startStep;
};

/** Each phase owns a tree view. The host only supplies ordered, ready applications. */
export function createFilePhase(source: FileSource, phase: 'response' | 'middleware') {
  const tree = new FileTreeView(source, phase);

  return <T extends EventKeys>(event: Events[T], select: T, next: Next, call: Parameters<typeof createFileTreeStep>[4]) => {
    return createFileTreeStep(event, select, next, tree.value, call, phase);
  };
}

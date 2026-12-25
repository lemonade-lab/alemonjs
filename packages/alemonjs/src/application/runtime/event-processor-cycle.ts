import { onFlowMessage } from './console/workflow.js';
import { matchReply, sendReply } from './console/replies.js';
import { trackRuntimeTask } from '../../common/runtime-scope.js';
/**
 * @fileoverview 消息处理快
 * 登录模块向核心模块发送数据
 * 核心模块调用模块索引
 * @module processor
 * @author ningmengchongshui
 */
import { Next, Events, EventKeys } from '../../types/index.js';
import { expendEvent } from './event-processor-event';
import { expendMiddleware } from './event-processor-middleware';
import { expendSubscribeCreate, expendSubscribeMount, expendSubscribeUnmount } from './event-processor-subscribe';
import { finishCurrentTrace } from './hook-event-context';
import { expendContext } from '../context';

/**
 * 消息体处理机制
 * @param event
 * @param key
 */
export const expendCycle = <T extends EventKeys>(valueEvent: Events[T], select: T, _config?: any) => {
  const nextEnd: Next = () => {
    finishCurrentTrace('completed');
  };
  // unmount
  const nextUnMount: Next = (cn, ...cns) => {
    if (cn) {
      nextEnd(...cns);

      return;
    }
    void trackRuntimeTask(expendSubscribeUnmount(valueEvent, select, nextEnd));
  };
  // event
  const nextEvent: Next = (cn, ...cns) => {
    if (cn) {
      nextUnMount(...cns);

      return;
    }
    const workflows = onFlowMessage(valueEvent, select);

    if (workflows !== undefined) {
      void trackRuntimeTask(workflows.then(dispatchResponses));

      return;
    }
    dispatchResponses();
  };
  const dispatchResponses = () => {
    const rule = matchReply(valueEvent, select);

    if (rule) {
      void trackRuntimeTask(sendReply(rule, valueEvent, select).then(() => nextUnMount()));

      return;
    }
    void trackRuntimeTask(expendEvent(valueEvent, select, nextUnMount));
  };
  // response content runs after legacy mount subscriptions and before routes.
  const nextResponseContent: Next = (cn, ...cns) => {
    if (cn) {
      nextEvent(...cns);

      return;
    }
    void trackRuntimeTask(expendContext(valueEvent, select, nextEvent, 'response'));
  };
  // mount
  const nextMount: Next = (cn, ...cns) => {
    if (cn) {
      nextResponseContent(...cns);

      return;
    }
    void trackRuntimeTask(expendSubscribeMount(valueEvent, select, nextResponseContent));
  };
  // middleware content runs before middleware routers and middleware files.
  const nextMiddlewareContent: Next = (cn, ...cns) => {
    if (cn) {
      nextMount(...cns);

      return;
    }
    void trackRuntimeTask(expendContext(valueEvent, select, nextMount, 'middleware'));
  };
  // middleware
  const nextCreate: Next = (cn, ...cns) => {
    if (cn) {
      nextMiddlewareContent(...cns);

      return;
    }
    void trackRuntimeTask(expendMiddleware(valueEvent, select, nextMiddlewareContent));
  };

  // create
  void trackRuntimeTask(expendSubscribeCreate(valueEvent, select, nextCreate));
};

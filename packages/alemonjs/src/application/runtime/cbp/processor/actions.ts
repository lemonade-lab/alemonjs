import { captureOutgoing } from './outgoing.js';
import { sendQueued, delivery } from '../../console/traffic.js';
import { transformCommandButtons } from '../../../command-policy.js';
import { translate } from '../../../../common/i18n.js';
import { runtimeScope, runtimeExecution, trackRuntimeTask } from '../../../../common/runtime-scope.js';
import * as flattedJSON from 'flatted';
import { ResultCode, createResult, Result, deviceId, generateUniqueId, sanitizeForSerialization, timeoutTime } from '../../../../common/index.js';
import type { Actions } from '../../../../types/index.js';
import { actionRequestResolves, actionRequestTimeouts } from './request-registry.js';
import { getDirectSend } from './transport.js';
import { createActionRequestEnvelope } from '../../../../common/cbp/normalize.js';

/**
 * 设置超时和回调（公用）
 */
const setupActionResolve = (requestId: string, resolve: (value: Result[] | PromiseLike<Result[]>) => void) => {
  actionRequestResolves.set(requestId, resolve);
  const timeout = setTimeout(() => {
    if (!actionRequestResolves.has(requestId) || !actionRequestTimeouts.has(requestId)) {
      return;
    }
    actionRequestResolves.delete(requestId);
    actionRequestTimeouts.delete(requestId);
    resolve([createResult(ResultCode.Fail, translate('result.action.timed.out'), null)]);
  }, timeoutTime);

  actionRequestTimeouts.set(requestId, timeout);
};

/**
 * 发送行为
 * 优先级：直连通道 > fork IPC > WebSocket
 * @param data
 */
export const sendAction = (data: Actions): Promise<Result[]> => {
  let notify: ReturnType<typeof captureOutgoing>;
  const requestId = generateUniqueId();
  try {
    notify = captureOutgoing(data, requestId);
  } catch {
    // An incomplete legacy payload must still reach its original adapter.
  }
  const pending = dispatchAction(data, requestId);
  if (notify) pending.then(results => notify?.(results)).catch(() => {});
  return pending;
};

const dispatchAction = (data: Actions, requestId: string): Promise<Result[]> => {
  if (runtimeScope.getStore() || !data.action?.startsWith('message.send')) return transmit(data, requestId);
  return sendQueued(
    () => transmit(data, requestId),
    () => [createResult(ResultCode.Fail, '发送队列已满', null)]
  ).then(
    results => {
      delivery(!results.some(r => r.code === ResultCode.Ok));
      return results;
    },
    error => {
      delivery(true);
      throw error;
    }
  );
};
const transmit = (data: Actions, requestId: string): Promise<Result[]> => {
  const payload = data.payload as any;

  if (payload?.params?.format) {
    data = { ...data, payload: { ...payload, params: { ...payload.params, format: transformCommandButtons(payload.params.format) } } } as Actions;
  }

  const scope = runtimeScope.getStore();

  if (scope) {
    if (scope.disposed || runtimeExecution.getStore()?.closed) {
      return trackRuntimeTask(Promise.reject(new Error('Test execution is closed')), false);
    }

    return trackRuntimeTask(scope.action(data), false);
  }
  return new Promise(resolve => {
    // 兼容旧平台包：legacy data 仍保留 actionId 字段
    data.actionId = requestId;
    data.DeviceId = deviceId;

    const envelope = createActionRequestEnvelope(data);
    // 清理不可序列化的值（如中间件挂载的函数），防止跨进程传输报错
    const safeData = sanitizeForSerialization(envelope);

    // 最优：直连通道（UDS V8 序列化，零桥接）
    const directSend = getDirectSend();

    if (directSend) {
      if (directSend(safeData)) {
        setupActionResolve(requestId, resolve);
      } else {
        resolve([createResult(ResultCode.Fail, translate('result.chatbot.client.is.not.available'), null)]);
      }

      return;
    }

    // 次选：fork IPC（经主进程桥接）
    if (process.env.__ALEMON_IPC === '1' && typeof process.send === 'function') {
      process.send({ type: 'ipc:data', data: safeData });
      setupActionResolve(requestId, resolve);

      return;
    }

    // WebSocket 模式（原有逻辑）
    if (!global.chatbotClient?.send) {
      resolve([createResult(ResultCode.Fail, translate('result.chatbot.client.is.not.available'), null)]);

      return;
    }
    // 发送数据
    global.chatbotClient?.send(flattedJSON.stringify(safeData));
    // 设置回调和超时
    setupActionResolve(requestId, resolve);
  });
};

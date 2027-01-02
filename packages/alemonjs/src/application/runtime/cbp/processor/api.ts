import { runtimeScope, runtimeExecution, trackRuntimeTask } from '../../../../common/runtime-scope.js';
import { type Result, deviceId, generateUniqueId, sanitizeForSerialization } from '../../../../common/index.js';
import type { Apis } from '../../../../types/index.js';
import { sendRequest } from './transport.js';
import { createApiRequestEnvelope } from '../../../../common/cbp/normalize.js';

/**
 * 发送接口请求
 * 优先级：直连通道 > fork IPC > WebSocket
 * @param data
 */
export const sendAPI = (data: Apis): Promise<Result[]> => {
  const scope = runtimeScope.getStore();

  if (scope) {
    if (scope.disposed || runtimeExecution.getStore()?.closed) {
      return trackRuntimeTask(Promise.reject(new Error('Test execution is closed')), false);
    }

    return trackRuntimeTask(scope.api(data), false);
  }
  const requestId = generateUniqueId();

  return sendRequest('api', requestId, () => {
    // 兼容旧平台包：legacy data 仍保留 apiId 字段
    data.apiId = requestId;
    data.DeviceId = deviceId;

    const envelope = createApiRequestEnvelope(data);

    // 清理不可序列化的值（如中间件挂载的函数），防止跨进程传输报错
    return sanitizeForSerialization(envelope);
  });
};

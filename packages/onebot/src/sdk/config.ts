import type WebSocket from 'ws';
type PromiseHandlers = {
  socket: WebSocket;
  sending: boolean;
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
};

// 行为回调
export const actionResolves = new Map<string, PromiseHandlers>();
// 超时器
export const actionTimeouts = new Map<string, NodeJS.Timeout>();
// 生成唯一标识符
export const generateUniqueId = () => {
  return Date.now().toString(36) + Math.random().toString(36).substring(2);
};
// 超时时间
export const timeoutTime = 1000 * 12; // 12秒

/** Reject only requests owned by the disconnected socket. */
export const rejectPendingActions = (reason: Error, socket: WebSocket) => {
  for (const [id, { reject, socket: owner }] of actionResolves) {
    if (owner !== socket) continue;
    actionResolves.delete(id);
    const timeout = actionTimeouts.get(id);
    actionTimeouts.delete(id);
    if (timeout) {
      clearTimeout(timeout);
    }
    reject(reason);
  }

};

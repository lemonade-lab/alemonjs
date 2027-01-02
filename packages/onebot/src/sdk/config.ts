import type WebSocket from 'ws';
type PromiseHandlers = {
  socket: WebSocket;
  timeout: NodeJS.Timeout;
  sending: boolean;
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
};

// 行为回调
export const actionResolves = new Map<string, PromiseHandlers>();
// The first terminal event owns cleanup, including synchronous ws.send callbacks.
export const takeAction = (id: string, socket: WebSocket) => {
  const pending = actionResolves.get(id);

  if (!pending) { return; }
  if (pending.socket !== socket) { return; }
  actionResolves.delete(id);
  clearTimeout(pending.timeout);

  return pending;
};
// Keep echo unique across sockets even when several actions start in the same tick.
let sequence = 0;

export const generateUniqueId = () => Date.now().toString(36) + (++sequence).toString(36).padStart(11, '0');
// 超时时间
export const timeoutTime = 1000 * 12; // 12秒

/** Reject only requests owned by the disconnected socket. */
export const rejectPendingActions = (reason: Error, socket: WebSocket) => {
  for (const [id, pending] of actionResolves) {
    if (pending.socket === socket) { takeAction(id, socket)?.reject(reason); }
  }
};

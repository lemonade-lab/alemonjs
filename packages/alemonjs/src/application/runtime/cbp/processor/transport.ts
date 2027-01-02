import * as flattedJSON from 'flatted';
import type { Result } from '../../../../common/index.js';
import { disconnectRequests, registerRequest, unavailable } from './request-registry.js';
/**
 * 传输层抽象 — 统一 直连通道 / fork IPC / WebSocket 的发送接口
 * 由 cbpClient 初始化时设置，供 sendAction / sendAPI 统一使用
 */
import type { DirectChannel } from '../../../../common/direct-channel.js';

type SendFunc = DirectChannel['send'];

let _directSend: SendFunc | null = null;

/**
 * 设置直连通道的发送函数
 */
export const setDirectSend = (fn: SendFunc | null) => {
  if (_directSend && _directSend !== fn) { disconnectRequests(_directSend); }
  _directSend = fn;
};

/**
 * 获取直连通道的发送函数（null 表示未选择直连模式）
 */
export const getDirectSend = (): SendFunc | null => _directSend;

const observed = new WeakSet<object>();

export function sendRequest(kind: 'action' | 'api', id: string, prepare: () => any): Promise<Result[]> {
  return new Promise((resolve, reject) => {
    const data = prepare();
    const direct = getDirectSend();
    const ipc = process.env.__ALEMON_IPC === '1' && typeof process.send === 'function';
    const socket = global.chatbotClient;

    if (!direct && !ipc && !socket?.send) { return resolve(unavailable()); }
    const owner = direct ?? (ipc ? process : socket);
    // Reserve before writing: a local transport may reply synchronously.
    const pending = registerRequest(kind, id, owner, resolve);
    const written = (error?: Error | null) => {
      if (error) { pending.fail(); }
    };

    try {
      if (direct) {
        if (!direct(data)) { pending.fail(); }
      } else if (ipc) {
        if (!observed.has(process)) {
          observed.add(process);
          process.once('disconnect', () => {
            observed.delete(process);
            disconnectRequests(process);
          });
        }
        // A false IPC return value denotes backpressure, not rejection.
        process.send({ type: 'ipc:data', data }, written);
      } else {
        if (!observed.has(socket)) {
          observed.add(socket);
          socket.once?.('close', () => disconnectRequests(socket));
        }
        socket.send(flattedJSON.stringify(data), written);
      }
    } catch (error) {
      if (pending.cancel()) { reject(error); }
    }
  });
}

import { qqErrorCode, responseStatus } from './sdk/instance.js';

type Scope = 'group' | 'c2c';
type Body = 'markdown' | 'text' | 'image' | 'audio' | 'video' | 'attachment';
const limits = new WeakMap<object, Map<string, number>>();
const ttl = 30 * 60 * 1000;

// A client belongs to one registered bot. Keep only the twelve possible negative
// observations per client, never message contents, recipient IDs or credentials.
export function nativeKeyboard(client: object, scope: string | undefined, body: Body) {
  return (limits.get(client)?.get(scope + '/' + body) ?? 0) <= Date.now();
}

export class KeyboardRejected extends Error {
  constructor(readonly failure: unknown, readonly body: Body) {
    super('当前消息类型不支持按钮组');
  }
}

// Only a rejection of the final POST is evidence. Do not infer anything from
// upload errors, missing IDs, access denials, network failures or generic 400s.
function explicitRejection(error: any, type: number) {
  const status = responseStatus(error);

  if (status !== 400 && status !== 422) { return false; }
  const data = error?.response?.data ?? error;
  const code = qqErrorCode(data);

  if (!Number.isSafeInteger(code) || code <= 0 || code === 304057 || code >= 50000000 || data.id || data.message_id || data.data?.id) { return false; }
  const message = String(data.message ?? data.msg ?? data.err_msg ?? '')
    .trim()
    .toLowerCase()
    .replace(/[。.!]$/, '');

  // A Markdown-only error is not evidence that Markdown itself cannot carry buttons.
  if (type === 2) {
    return [
      'keyboard is not supported for msg_type 2',
      'msg_type 2 does not support keyboard',
      'keyboard is not supported for this message type',
      '当前消息类型不支持按钮组',
      '当前消息类型不支持按钮'
    ].includes(message);
  }

  return [
    'keyboard is only supported for markdown messages',
    'keyboard only supports markdown messages',
    'keyboard requires markdown',
    'keyboard is not supported for this message type',
    'keyboard is not supported for msg_type ' + type,
    'msg_type ' + type + ' does not support keyboard',
    '当前消息类型不支持按钮',
    '当前消息类型不支持按钮组',
    '仅markdown消息支持按钮',
    '按钮仅支持markdown消息'
  ].includes(message);
}

export async function submitKeyboard(client: object, scope: Scope, body: Body, request: any, send: (data: any) => Promise<any>) {
  if (!request.keyboard?.content || ![0, 2, 7].includes(request.msg_type)) { return send(request); }
  if (request.msg_type === 2) { body = 'markdown'; }
  try {
    return await send(request);
  } catch (error) {
    if (!explicitRejection(error, request.msg_type)) { throw error; }
    const cache = limits.get(client) ?? new Map<string, number>();

    cache.set(scope + '/' + body, Date.now() + ttl);
    limits.set(client, cache);
    throw new KeyboardRejected(error, body);
  }
}

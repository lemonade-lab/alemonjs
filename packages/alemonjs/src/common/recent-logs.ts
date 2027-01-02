import { randomUUID } from 'node:crypto';

const stream = randomUUID();
const capacity = 500;

type Row = { seq: number; time: number; level: string; plugin: string; text: string; operationId?: string };
const rows: Row[] = [];
let seq = 0;
let traceId: () => string | undefined = () => undefined;

export function setLogTrace(resolve: typeof traceId) {
  traceId = resolve;
}
let owner: () => string | undefined = () => undefined;

export function setLogOwner(resolve: typeof owner) {
  owner = resolve;
}

// Never retain arbitrary object payloads, headers, stacks or event bodies.
function summary(value: unknown): string {
  if (typeof value === 'string') { return value.slice(0, 1024); }
  if (typeof value === 'number' || typeof value === 'boolean') { return String(value); }
  if (value && typeof value === 'object') {
    const message = Object.getOwnPropertyDescriptor(value, 'message')?.value;

    if (typeof message === 'string') { return message.slice(0, 1024); }
  }

  return '[省略]';
}

export function recordLog(level: string, args: unknown[], plugin?: string, operationId?: string) {
  try {
    const message = args.slice(0, 6).map(summary).join(' ');
    const text = /MessageText|UserKey|password|passwd|secret|token|authorization|cookie|bearer|api[-_ ]?key|密钥|密码|凭据|https?:\/\/[^\s/]+@/i.test(message)
      ? '[敏感日志已隐藏]'
      : message.slice(0, 1024);

    const name = plugin || owner() || '未知';
    const reference = operationId || traceId();
    const row = { seq: ++seq, time: Date.now(), level, plugin: name, text, operationId: reference };

    rows[(seq - 1) % capacity] = row;
  } catch {
    // Diagnostic collection must not interrupt a handler.
  }
}

export function recentLogs(input: { stream?: string; after?: number }) {
  const after = Number.isSafeInteger(input.after) && input.after >= 0 ? input.after : 0;
  const reset = input.stream !== stream || after > seq;
  const first = seq - rows.length + 1;
  const items: Row[] = [];

  for (let i = reset ? first : Math.max(first, after + 1); i <= seq; i++) { items.push(rows[(i - 1) % capacity]); }

  return { stream, seq, gap: reset ? !!input.stream : after + 1 < first, items };
}

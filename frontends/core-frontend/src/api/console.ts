import { resolveAPIUrl, type RuntimeApp } from './runtime';

export type Plugin = {
  location: { main: boolean; fragments: string[] } | null;
  name: string;
  order: number;
  enabled: boolean;
  prefix: string;
  fields: { key: string; title: string; value: Value; type: string; secret: boolean; required: boolean }[];
  channelMentionOnly?: boolean;
};
export type Value = string | number | boolean | null;
export type State = {
  safe?: boolean;
  revision: string;
  fields: { path: string; title: string; initial: Value; options?: string[]; hint: string; restart?: boolean }[];
  values: Record<string, Value>;
  apps: Plugin[];
  exportablePlugins: string[];
  runtime: RuntimeApp[];
  movedCount?: number;
};
export class AdminError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

// A message only asks other tabs to revalidate. It carries no identity or token.
export const sessionChanges = typeof BroadcastChannel !== 'undefined' && new BroadcastChannel(resolveAPIUrl('api/console/auth-session'));

export async function admin<T = State>(token: string, path = 'state', revision = '', body?: unknown): Promise<T> {
  const file = body instanceof File;
  const base = path.startsWith('auth-') ? 'api/console/' : 'api/system/';
  const res = await fetch(resolveAPIUrl(base + path), {
    method: body === undefined ? 'GET' : 'POST',
    keepalive: path === 'auth-logout',
    headers: {
      ...(path === 'auth-login' && (body as { method?: string })?.method === 'workbench' ? { 'X-ALX-Authorize': '1' } : {}),
      Authorization: 'Bearer ' + token, 'X-Console-Revision': revision, 'Content-Type': file ? 'application/octet-stream' : 'application/json' },
    body: file ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(['manage', 'ops-write', 'ops-read'].includes(path) ? 900000 : 45000)
  });
  if (!res.headers.get('content-type')?.includes('application/json')) throw Error('请检查服务版本及代理路径');
  const result = await res.json();
  if (!res.ok) throw new AdminError(result.message, res.status);
  if (sessionChanges && (['auth-login', 'auth-logout', 'auth-password'].includes(path) || (path === 'auth-roles' && (body as { op?: string })?.op))) {
    sessionChanges.postMessage(null);
  }
  return result.data;
}

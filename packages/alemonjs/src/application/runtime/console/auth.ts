import { catalog, declarations, directory, edit, roleView, type PanelPermission } from './roles.js';
import { getRuntimeApp } from '../store.js';
import { createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { atomic, check, hash, home } from './storage.js';

const minute = 60_000;
const key = () => randomBytes(32).toString('base64url');
// A browser secret is neither a Bearer nor an application credential.
const resumeKey = randomBytes(32);
const browserToken = (secret: string) => createHmac('sha256', resumeKey).update(secret).digest('base64url');

type Method = 'workbench' | 'code' | 'password' | 'member';
type Member = { id: string; role: string; name: string; access: { app: string; actions: string[] }[] };
type Grant = { active: () => boolean; parent: string; app: string; actions: string[] };
type Session = { member?: Member; grant?: Grant; method: Method; expires: number; appsKey: string; resume?: string; scope?: string; browser?: boolean };
const sessions = new Map<string, Session>();
const codes = new Map<string, { digest: string; expires: number; remaining: number }>();
let nextCode = 0;
let passwordBusy = false;
let failures = 0;
let blockedUntil = 0;

function equal(a: string, b: string) {
  return timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
}
function byDigest(digest: string) {
  const session = sessions.get(digest);

  if (!session || session.expires <= Date.now()) { return; }
  if (session.grant && (!sessions.has(session.grant.parent) || !session.grant.active())) { return; }

  return session;
}
function current(header: string) {
  return byDigest(hash(header));
}
export function answerConsoleCheck(message: unknown) {
  if (!message || typeof message !== 'object' || !('type' in message) || message.type !== 'console:check') {
    return;
  }
  const { id, digest } = message as { id?: string; digest?: string };

  if (process.connected && typeof id === 'string' && typeof digest === 'string') {
    const session = byDigest(digest);

    process.send?.({ type: 'console:result', id, allowed: Boolean(session && !session.member && !session.grant) }, () => {});
  }
}
export function requireAdmin(header: string) {
  const admin = current(header);

  check(admin, '请重新登录管理面板', 401);
  check(!admin.member && !admin.grant, '需要系统管理权限', 403);
}
// A separate credential keeps the panel Bearer token out of plugin cookies.
// Only live panel sessions (at most 32) can grant access.
export const appsCookie = (port?: number) => 'alemon_apps_' + port;
export function requireLogin(header: string) {
  const session = current(header);

  check(session, '请重新登录管理面板', 401);
  check(!session.grant, '需要登录会话', 403);

  return session;
}
export const resumeCookie = (port?: number) => 'alemon_resume_' + port;

export function checkSessionScope(digest: string, scope: string, browser?: { secret?: string }) {
  const session = byDigest(digest);

  check(session && (session.scope || '') === scope, '登录环境已变更，请重新登录', 401);
  if (browser && !session.grant && (session.browser || browser.secret)) {
    check(browser.secret && session.resume === browser.secret, '浏览器登录身份已变更', 401);
  }
}

function revoke(digest: string) {
  for (const [id, session] of sessions) { if (session.grant?.parent === digest) { sessions.delete(id); } }
  sessions.delete(digest);
}

export function restoreSession(secret: string, scope: string) {
  check(/^[A-Za-z0-9_-]{43}$/.test(secret), '请重新登录管理面板', 401);
  const token = browserToken(secret);

  checkSessionScope(hash('Bearer ' + token), scope);
  const { method, expires } = requireLogin('Bearer ' + token);

  return { token, method, expires, remainingMs: expires - Date.now() };
}
export function appsSession(header: string) {
  const session = requireLogin(header);

  return { value: session.appsKey, resume: session.resume, maxAge: session.expires - Date.now() };
}
// Only the HTTP dispatcher can bind a verified session to a plugin request.
const requests = new WeakMap<object, { digest: string; name: string; id: string; active:() => boolean }>();

export function verifyAppAccess(header: string, cookie?: string) {
  if (current(header)) {
    return hash(header);
  }
  check(!/^Bearer\s/i.test(header), '管理会话已失效', 401);
  if (cookie && /^[A-Za-z0-9_-]{43}$/.test(cookie)) {
    for (const [digest, session] of sessions) {
      if (!session.grant && session.expires > Date.now() && timingSafeEqual(Buffer.from(session.appsKey), Buffer.from(cookie))) {
        return digest;
      }
    }
  }
  check(false, '请重新登录管理面板', 401);
}

export function attachPanelSession(ctx: object, digest: string, name: string, active: () => boolean) {
  requests.set(ctx, { digest, name, id: hash(name + ':' + digest), active });
}

/** Non-secret identity for the current app. Recheck after asynchronous reads before writing. */
export function requirePanelSession(ctx: { get(name: string): string }, action = 'read') {
  const request = requests.get(ctx);
  const session = request && byDigest(request.digest);

  check(session, '请重新登录管理面板', 401);
  check(request.active(), '应用已停止或重载', 403);
  const granted = session.member?.access.find(a => a.app === request.name)?.actions ?? session.grant?.actions;
  const administrator = !session.member && !session.grant;
  const actions = administrator ? [] : (catalog().find(a => a.name === request.name)?.permissions ?? []).filter(p => granted?.includes(p.id)).map(p => p.id);

  check(administrator || (granted && (action === 'read' || actions.includes(action))), '未授权此操作', 403);
  const expected = ctx.get('X-Panel-Session');

  check(!expected || expected === request.id, '管理会话已切换，请刷新面板', 401);

  return { id: request.id, administrator, actions, remainingMs: session.expires - Date.now() };
}

// Restricted bearer sessions are accepted only on explicitly registered Koa endpoints.
const endpoints = new WeakMap<object, Map<string, string>>();

export function registerPanelRoutes(router: object, routes: Record<string, string>, permissions: Record<string, PanelPermission> = {}) {
  const items = new Map<string, PanelPermission>();

  for (const id of new Set([...Object.values(routes), ...Object.keys(permissions)])) {
    if (id === 'read') { continue; }
    const meta = Object.hasOwn(permissions, id) ? permissions[id] : { label: id };

    check(
      /^[a-zA-Z][a-zA-Z0-9.:-]{0,63}$/.test(id) && typeof meta?.label === 'string' && !!meta.label.trim() && (!meta.group || typeof meta.group === 'string'),
      '无效面板权限'
    );
    items.set(id, { label: meta.label, group: meta.group });
  }
  declarations.set(router, items);
  endpoints.set(router, new Map(Object.entries(routes)));
}
export function panelGrant(digest: string) {
  const s = byDigest(digest);

  return s?.grant || s?.member;
}
export function panelRouteAllowed(digest: string, app: string, router: object, route: string) {
  const session = byDigest(digest);
  const grant = session?.member ? session.member.access.find(x => x.app === app) : session?.grant;

  if (session?.member && !grant) { return false; }
  if (!grant) { return !!byDigest(digest); }
  const routes = endpoints.get(router);
  const action
    = routes?.get(route)
    ?? (route.startsWith('GET ') && /^[-a-zA-Z0-9_.]+$/.test(route.split('/').pop())
      ? routes?.get(route.slice(0, route.lastIndexOf('/') + 1) + ':id')
      : undefined);

  return grant.app === app && !!action && (action === 'read' || grant.actions.includes(action));
}
export function memberWebAccess(digest: string, app: string) {
  const member = byDigest(digest)?.member;

  return member?.access.some(x => x.app === app) && catalog().some(a => a.name === app && a.web);
}
const workbenchTickets = new Map<string, { scope: string; until: number }>();

// Tickets stay between the local control socket and the workbench proxy.
export function grantWorkbenchLogin(scope: string) {
  check(typeof scope === 'string' && /^[a-f0-9]{64}$/.test(scope), '工作台会话无效', 403);
  const ticket = key();

  while (workbenchTickets.size >= 32) { workbenchTickets.delete(workbenchTickets.keys().next().value); }
  workbenchTickets.set(hash(ticket), { scope, until: Date.now() + 10000 });

  return ticket;
}

type LoginContext = { workbench?: boolean; autoLogin?: boolean; ticket?: string; scope?: string; browser?: boolean; secret?: string };
function hasBrowserSession(context: LoginContext) {
  return !!context.secret && !!byDigest(hash('Bearer ' + browserToken(context.secret)));
}
function issue(method: Method, context: LoginContext, member?: Member) {
  if (context.secret) {
    const old = hash('Bearer ' + browserToken(context.secret));
    const previous = byDigest(old);

    if (Boolean(previous) && previous.scope === context.scope) { revoke(old); }
  }
  const resume = key();
  const token = browserToken(resume);
  const expires = Date.now() + (method === 'code' || method === 'workbench' ? 30 : 720) * minute;

  while (sessions.size >= 32) { sessions.delete(sessions.keys().next().value); }
  sessions.set(hash('Bearer ' + token), { member, method, expires, resume, appsKey: key(), scope: context.scope, browser: context.browser });

  return { token, method, expires, remainingMs: expires - Date.now() };
}

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 32, { N: 131072, r: 8, p: 1, maxmem: 192 * 1024 * 1024 }, (err, value) => (err ? reject(err) : resolve(value)));
  });
}
async function verify(file: string, password: string) {
  check(Date.now() >= blockedUntil, '密码尝试过多，请稍后重试或使用临时登录', 429);
  check(existsSync(file), '尚未设置固定密码，请先临时登录', 401);
  const { salt, digest } = JSON.parse(readFileSync(file, 'utf8'));

  check(typeof salt === 'string' && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest), '密码记录无效，请通过临时登录重置');
  if (!timingSafeEqual(await derive(password, salt), Buffer.from(digest, 'hex'))) {
    if (++failures >= 5) {
      blockedUntil = Date.now() + minute;
      failures = 0;
    }
    check(false, '固定密码不正确', 401);
  }
  failures = 0;
}

export async function authenticate(action: string, header: string, input: Record<string, unknown>, context: LoginContext = {}) {
  const now = Date.now();

  for (const [id, c] of codes) { if (c.expires <= now) { codes.delete(id); } }
  for (const id of sessions.keys()) { if (!byDigest(id)) { sessions.delete(id); } }
  check(input && typeof input === 'object' && !Array.isArray(input), '需要 JSON 对象');
  const file = join(home(), 'password.json');

  if (action === 'auth-options') {
    const workbench = context.workbench && !hasBrowserSession(context);

    return {
      hasPassword: existsSync(file),
      ...(workbench ? { workbench: true } : {}),
      ...(workbench && context.autoLogin ? { autoLogin: true } : {})
    };
  }
  if (action === 'auth-login' && input.method === 'workbench') {
    const digest = hash(context.ticket || '');
    const grant = workbenchTickets.get(digest);

    workbenchTickets.delete(digest);
    check(context.browser && grant && grant.until > now && grant.scope === context.scope, '工作台授权已失效，请重新授权', 403);
    // Another tab may have signed in as a member since auth-options.
    check(!hasBrowserSession(context), '当前浏览器已有登录身份，请刷新页面', 409);

    return issue('workbench', context);
  }
  if (action === 'auth-roles') {
    requireAdmin(header);
    if (!input.op) { return roleView(); }
    check(!passwordBusy, '正在处理密码，请稍后重试', 429);
    passwordBusy = true;
    try {
      const result = await edit(input, derive, () => requireAdmin(header));

      for (const [id, s] of sessions) { if (s.member && (s.member.id === input.id || s.member.role === input.id)) { sessions.delete(id); } }

      return result;
    } finally {
      passwordBusy = false;
    }
  }
  if (action === 'auth-delegate') {
    requireAdmin(header);
    const admin = current(header);
    const { app, actions = [], minutes = 15 } = input;

    check(
      typeof app === 'string'
        && !!app
        && app.length <= 214
        && Array.isArray(actions)
        && actions.length <= 64
        && actions.every(a => typeof a === 'string' && /^[a-zA-Z][a-zA-Z0-9.:-]{0,63}$/.test(a)),
      '无效应用或授权项'
    );
    check(typeof minutes === 'number' && Number.isInteger(minutes) && minutes >= 1 && minutes <= 720, '授权时长无效');
    const target = getRuntimeApp(app);

    check(target?.enabled && target.status === 'ready' && target.capabilities.httpApi, '应用未就绪', 403);
    const active = () => getRuntimeApp(app) === target && target.enabled && target.status === 'ready';

    check(sessions.size < 32, '会话数量已达上限', 429);
    const token = key();
    const expires = Math.min(admin.expires, now + minutes * minute);

    sessions.set(hash('Bearer ' + token), {
      method: admin.method,
      scope: admin.scope,
      appsKey: '',
      expires,
      grant: { active, parent: hash(header), app, actions: [...new Set(actions)] }
    });

    return { token, expires, app, actions };
  }
  if (action === 'auth-session') {
    const active = requireLogin(header);

    if (active.member) {
      const member = active.member;
      const runtime = catalog()
        .filter(a => a.web && member.access.some(x => x.app === a.name))
        .map(a => ({ name: a.name, kind: 'plugin', enabled: true, status: 'ready', capabilities: { web: true, panelTitle: a.title } }));

      return { remainingMs: active.expires - now, runtime, member: member.name };
    }

    return { remainingMs: Math.max(0, active.expires - Date.now()) };
  }
  if (action === 'auth-logout') {
    revoke(hash(header));

    return {};
  }
  if (action === 'auth-code') {
    check(now >= nextCode, '请求过于频繁，请等待 ' + Math.ceil((nextCode - now) / 1000) + ' 秒', 429);
    const id = key();
    const code = String(randomInt(100000000)).padStart(8, '0');

    nextCode = now + 30000;
    codes.set(id, { digest: hash(code), expires: now + 5 * minute, remaining: 5 });
    // Only write to the process terminal, never to the framework logger or HTTP response.
    process.stderr.write('[ALemonJS Console] 请求 ' + id.slice(0, 6) + ' 的管理验证码：' + code + '（5 分钟内有效，仅供本人登录，请勿转发）\n');

    return { id };
  }
  const { method, value, id, password } = input;

  if (action === 'auth-login' && method === 'member') {
    check(typeof value === 'string' && value.length <= 128 && typeof input.name === 'string', '账号或密码错误', 401);
    check(!passwordBusy && Date.now() >= blockedUntil, '请稍后重试', 429);
    passwordBusy = true;
    try {
      const db = directory();
      const account = db.accounts.find(a => a.name === input.name && a.enabled);
      const role = db.roles.find(r => r.id === account?.role);
      const actual = await derive(value, account?.salt || key());

      if (!account || !role || !equal(actual.toString('hex'), account.digest)) {
        if (++failures >= 5) {
          blockedUntil = Date.now() + minute;
          failures = 0;
        }
        check(false, '账号或密码错误', 401);
      }
      failures = 0;

      return issue('member', context, { id: account.id, name: account.name, role: role.id, access: role.access });
    } finally {
      passwordBusy = false;
    }
  }
  if (action === 'auth-login' && method === 'code') {
    check(typeof id === 'string', '请先获取验证码', 401);
    const challenge = codes.get(id);

    check(challenge, '验证码已过期或失效，请重新获取', 401);
    if (--challenge.remaining === 0) { codes.delete(id); }
    check(typeof value === 'string' && equal(challenge.digest, hash(value)), '验证码不正确或已失效', 401);
    codes.delete(id);

    return issue('code', context);
  }
  const session = current(header);

  if (action === 'auth-password') {
    requireAdmin(header);
    check(session, '请重新登录管理面板', 401);
    check(session.method !== 'workbench', '修改密码请使用控制台原有登录方式', 403);
    check(typeof password === 'string' && password.trim().length >= 8 && password.length <= 32, '固定密码需为 8–32 个字符');
  } else {
    check(action === 'auth-login' && method === 'password', '不支持的认证操作');
  }
  check(!passwordBusy, '正在处理密码，请稍后重试', 429);
  passwordBusy = true;
  try {
    if (action === 'auth-login' || session.method === 'password') {
      check(typeof value === 'string' && value.length <= 128, '请输入当前密码');
      await verify(file, value);
      if (action === 'auth-login') { return issue('password', context); }
    }
    const salt = randomBytes(16).toString('hex');
    const digest = (await derive(password as string, salt)).toString('hex');

    check(current(header) === session, '会话已过期，请重新登录', 401);
    atomic(file, JSON.stringify({ salt, digest }));
    sessions.clear();
    codes.clear();
    nextCode = failures = blockedUntil = 0;

    return {};
  } finally {
    passwordBusy = false;
  }
}

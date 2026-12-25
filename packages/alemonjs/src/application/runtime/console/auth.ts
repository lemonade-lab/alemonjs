import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { atomic, check, hash, home } from './storage.js';

const minute = 60_000;
const key = () => randomBytes(32).toString('base64url');
type Method = 'code' | 'password' | 'token';
type Session = { method: Method; expires: number };
const sessions = new Map<string, Session>();
const codes = new Map<string, { digest: string; expires: number; remaining: number }>();
let nextCode = 0;
let passwordBusy = false;
let failures = 0;
let blockedUntil = 0;

function equal(a: string, b: string) {
  return timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
}
function legacy(header: string) {
  const token = process.env.ALEMONJS_CONSOLE_TOKEN;
  return token && token.length >= 16 && equal(header, 'Bearer ' + token);
}
function current(header: string) {
  const session = sessions.get(hash(header));
  return session && session.expires > Date.now() ? session : undefined;
}
export function requireAdmin(header: string) {
  check(current(header) || legacy(header), '请重新登录管理面板', process.env.ALEMONJS_CONSOLE_TOKEN ? 401 : 403);
}
function issue(method: Method) {
  const token = key();
  const expires = Date.now() + (method === 'code' ? 30 : 720) * minute;
  while (sessions.size >= 32) sessions.delete(sessions.keys().next().value);
  sessions.set(hash('Bearer ' + token), { method, expires });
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

export async function authenticate(action: string, header: string, input: Record<string, unknown>) {
  const now = Date.now();
  for (const [id, c] of codes) if (c.expires <= now) codes.delete(id);
  for (const [id, s] of sessions) if (s.expires <= now) sessions.delete(id);
  check(input && typeof input === 'object' && !Array.isArray(input), '需要 JSON 对象');
  if (action === 'auth-session') {
    const active = current(header);
    check(active, '管理会话已结束，请重新登录', 401);
    return { remainingMs: Math.max(0, active.expires - Date.now()) };
  }
  if (action === 'auth-logout') {
    sessions.delete(hash(header));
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
  if (action === 'auth-login' && method === 'code') {
    check(typeof id === 'string', '请先获取验证码', 401);
    const challenge = codes.get(id);
    check(challenge, '验证码已过期或失效，请重新获取', 401);
    if (--challenge.remaining === 0) codes.delete(id);
    check(typeof value === 'string' && equal(challenge.digest, hash(value)), '验证码不正确或已失效', 401);
    codes.delete(id);
    return issue('code');
  }
  if (action === 'auth-login' && method === 'token') {
    check(typeof value === 'string' && legacy('Bearer ' + value), '管理令牌无效', 401);
    return issue('token');
  }

  const file = join(home(), 'password.json');
  const session = current(header);
  if (action === 'auth-password') {
    check(session && session.method !== 'token', '请通过临时登录或密码登录修改密码', 403);
    check(typeof password === 'string' && password.trim().length >= 12 && password.length <= 128, '固定密码需为 12–128 个字符');
  } else {
    check(action === 'auth-login' && method === 'password', '不支持的认证操作');
  }
  check(!passwordBusy, '正在处理密码，请稍后重试', 429);
  passwordBusy = true;
  try {
    if (action === 'auth-login' || session.method === 'password') {
      check(typeof value === 'string' && value.length <= 128, '请输入当前密码');
      await verify(file, value);
      if (action === 'auth-login') return issue('password');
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

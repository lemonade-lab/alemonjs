import { safeMode } from '../health.js';
import { readOperations, writeOperations } from './operations.js';
import { policies as operationRules } from './operations-policy.js';
import { backup } from './backups.js';
import { offlineRun, offlineStatus } from './offline.js';
import { traces } from './traces.js';
import { recentLogs } from '../../../common/recent-logs.js';
import { connectionSnapshot, reconnectAccount } from './connections.js';
import { catalogItems, details } from './catalog.js';
import { packageStatus, manage } from './packages.js';
import { installed } from '../load-modules/managed.js';
import { metrics } from './metrics.js';
import { appsCookie, resumeCookie, appsSession, restoreSession, authenticate, requireAdmin } from './auth.js';
import { openWebhook } from '../panel-runtime.js';
import { timingSafeEqual } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type KoaRouter from 'koa-router';
import { DisposalPendingError, loadAppPackage, unloadAppPackage, reloadAppPackage, refreshAppPackageOrder } from '../load-modules/loadChild.js';
import { getConfig } from '../../../common/config.js';
import { logger } from '../../../common/logger.js';
import { getRuntimeApp, listRuntimeApps } from '../store.js';
import {
  configPlugins,
  previewImport,
  transferNames,
  configMoveNames,
  moveConfigs,
  configLocation,
  transferConfig,
  configure,
  configureApp,
  fields,
  settings,
  pluginFields
} from './settings.js';
import { check, ConsoleError, hash, home } from './storage.js';
type Context = KoaRouter.RouterContext;
async function body(ctx: Context, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;

  check((ctx.request.length ?? 0) <= limit, '请求过大', 413);
  for await (const chunk of ctx.req) {
    size += chunk.length;
    check(size <= limit, '请求过大', 413);
    chunks.push(chunk);
  }

  return Buffer.concat(chunks);
}
function state() {
  const config = settings();
  const revision = hash(JSON.stringify([config.raw, installed(), operationRules()]));
  const apps = config.apps.map(({ name, order, enabled, command, channelMentionOnly }) => ({
    name,
    order,
    enabled,
    location: configLocation(config, name),
    fields: pluginFields(config, name),
    prefix: command?.prefix ?? '',
    channelMentionOnly
  }));

  return {
    config,
    view: {
      revision,
      safe: safeMode(),
      exportablePlugins: configPlugins(config),
      fields,
      values: config.values,
      apps,
      runtime: listRuntimeApps()
    }
  };
}
let writing = false;
export async function exclusiveOperations(job: () => Promise<void>) {
  if (writing) return;
  writing = true;
  try {
    await job();
  } finally {
    writing = false;
  }
}

async function change(ctx: Context, action: string) {
  check(!writing, '另一个操作正在执行，请稍后刷新', 409);
  writing = true;
  try {
    const limit = action === 'import' || action === 'import-preview' ? 3 : 1;
    const input = await body(ctx, limit * 1024 * 1024);

    requireAdmin(ctx.get('Authorization'));
    const { config, view } = state();
    const credential = ctx.get('Authorization');
    config.authorize = () => requireAdmin(credential);

    check(ctx.get('X-Console-Revision') === view.revision, '数据已更新，请刷新后重试', 409);
    let data;

    try {
      data = JSON.parse(input.toString());
    } catch {
      throw new ConsoleError('请求格式无效');
    }
    check(data && typeof data === 'object', '请求格式无效');
    if (safeMode())
      check(
        (action === 'plugin' && data.operation === 'disable') ||
          (action === 'ops-write' && ['restore', 'backup', 'safe-rollback', 'resume-service'].includes(data.op)),
        '安全模式禁止执行业务',
        403
      );
    if (action === 'import-preview') {
      return { names: previewImport(config, data) };
    }
    const selected = action === 'export' || action === 'import' ? transferNames(config, data) : undefined;
    const moved = action === 'split' || action === 'merge' ? configMoveNames(config, action, data) : undefined;

    mkdirSync(home(), { recursive: true, mode: 0o700 });
    const actor = '管理员 · ' + hash(ctx.get('Authorization')).slice(0, 10);
    let result;
    const audit = (status: string) =>
      appendFileSync(
        join(home(), 'audit.jsonl'),
        JSON.stringify({
          time: new Date().toISOString(),
          action,
          actor,
          status,
          apps: moved ?? selected,
          account:
            action === 'reconnect' && typeof data.Platform === 'string' && typeof data.BotId === 'string'
              ? [data.Platform.slice(0, 64), data.BotId.slice(0, 128)]
              : undefined,
          app: ['plugin', 'export', 'import', 'split', 'merge'].includes(action) && config.apps.some(a => a.name === data.name) ? data.name : undefined,
          operation:
            action === 'ops-write'
              ? String(data.op).slice(0, 32)
              : action === 'manage'
              ? data.operation
              : action === 'plugin' && ['options', 'enable', 'disable', 'reload'].includes(data.operation)
              ? data.operation
              : undefined
        }) + '\n',
        { mode: 0o600 }
      );

    audit('start');
    try {
      if (['config', 'plugin', 'import', 'split', 'merge', 'manage'].includes(action) || (action === 'ops-write' && ['scope', 'restore'].includes(data.op)))
        config.beforeWrite = () => backup(action === 'ops-write' ? data.op : action, actor, config, data.op === 'restore' ? data.id : undefined);
      if (action === 'ops-write') {
        result = await writeOperations(data, config, actor);
      } else if (moved) {
        moveConfigs(config, moved, action === 'split');
      } else if (action === 'export' || action === 'import') {
        const yaml = transferConfig(config, action, data, selected);

        if (action === 'export') {
          audit('ok');

          return { yaml };
        }
      } else if (action === 'config') {
        configure(config, data);
      } else if (action === 'reconnect') {
        await reconnectAccount(data.Platform, data.BotId);
      } else if (action === 'manage') {
        check(getConfig().value.apps === getConfig().storedValue.apps, '插件列表被启动参数覆盖');
        check(!installed().some(item => item.id === data.id && item.localBranch), '请在更新中心操作 Git 插件');
        await manage(data, config);
      } else if (action === 'plugin') {
        const { name, operation, options } = data;
        const app = config.apps.find(a => a.name === name);

        check(app && name !== 'main' && getRuntimeApp(name)?.kind !== 'main', '插件不在配置中');
        check(getConfig().value.apps === getConfig().storedValue.apps, '插件列表被启动参数覆盖');

        if (operation === 'options') {
          check(options && Object.keys(options).every(key => ['order', 'prefix', 'channelMentionOnly'].includes(key)), '无效插件设置');
          configureApp(config, name, options, data.business);
          refreshAppPackageOrder();
        } else {
          check(['enable', 'disable', 'reload'].includes(operation), '无效插件操作');
          if (operation === 'reload') {
            check(app.enabled, '请先启用插件');
          } else if (app.enabled !== (operation === 'enable')) {
            configureApp(config, name, { enabled: operation === 'enable' });
          }
          try {
            if (operation === 'reload') {
              await reloadAppPackage(name);
            } else if (operation === 'enable') {
              await loadAppPackage(name);
            } else {
              await unloadAppPackage(name);
            }
          } catch (error) {
            if (error instanceof DisposalPendingError) throw new ConsoleError(error.message, 409);
            throw new ConsoleError('运行操作失败，启动配置已保留。请检查插件状态与日志后重试', 409);
          }
        }
      } else {
        throw new ConsoleError('未知操作');
      }
      audit('ok');
    } catch (error) {
      audit('failed');
      throw error;
    }

    return { ...state().view, movedCount: moved?.length, result };
  } finally {
    writing = false;
  }
}
const systemActions = new Set([
  'ops-read',
  'ops-write',
  'offline-test',
  'message-traces',
  'logs',
  'metrics',
  'bots',
  'reconnect',
  'catalog',
  'details',
  'package-status',
  'manage',
  'config',
  'plugin',
  'import-preview',
  'import',
  'export',
  'split',
  'merge'
]);
const authActions = new Set(['auth-roles', 'auth-delegate', 'auth-login', 'auth-restore', 'auth-options', 'auth-code', 'auth-session', 'auth-password', 'auth-logout']);

export async function consoleApi(ctx: Context) {
  ctx.set('Cache-Control', 'no-store');
  ctx.set('X-Content-Type-Options', 'nosniff');
  try {
    const hookId = ctx.params.hookId;

    if (safeMode())
      check(
        !hookId &&
          [
            'state',
            'logs',
            'metrics',
            'ops-read',
            'ops-write',
            'plugin',
            'package-status',
            'auth-options',
            'auth-code',
            'auth-login',
            'auth-restore',
            'auth-session',
            'auth-logout'
          ].includes(ctx.params.action ?? (ctx.method === 'GET' ? 'state' : '')),
        '安全模式禁止执行业务',
        403
      );
    if (hookId) {
      const hook = openWebhook(hookId);
      check(hook, 'Webhook 接收方未启用', 403);
      const valid = () => {
        const signature = hook.digest();
        return signature?.length === 64 && timingSafeEqual(signature, Buffer.from(hash(ctx.get('Authorization'))));
      };

      check(valid(), 'Webhook 令牌无效', 401);
      const bytes = await body(ctx, 16384);
      let payload;

      try {
        payload = JSON.parse(bytes.toString());
      } catch {
        throw new ConsoleError('需要 JSON 对象');
      }
      check(valid() && hook.receive(payload), '任务未启用或凭据已更新', 403);
      ctx.status = 202;
      ctx.body = { code: 202, message: '已接收' };

      return;
    }
    const { action } = ctx.params;
    const header = ctx.get('Authorization');
    if (ctx.method === 'POST' && ctx.path.startsWith('/api/console/') && authActions.has(action)) {
      check(ctx.is('application/json'), '需要 JSON 请求', 415);
      const bytes = await body(ctx, action === 'auth-roles' ? 262144 : 4096);
      let input;

      try {
        input = JSON.parse(bytes.toString());
      } catch {
        throw new ConsoleError('需要 JSON 对象');
      }
      // Cookies ignore ports. ALemonX additionally namespaces them by robot root.
      const name = resumeCookie(ctx.req.socket.localPort);
      const scope = ctx.get('X-ALX-Session-Scope');
      const secret = ctx.cookies.get(name, { signed: false });
      const origin = ctx.get('Origin');
      const site = ctx.get('Sec-Fetch-Site');
      const sameOrigin =
        (!site || site === 'same-origin') &&
        (origin === `${ctx.protocol}://${ctx.host}` || (site === 'same-origin' && /^https?:\/\//.test(origin) && ctx.get('Referer').startsWith(origin + '/')));
      if (action === 'auth-restore') {
        check(sameOrigin && 'x-console-revision' in ctx.headers, '仅允许同源控制台恢复登录', 403);
      }
      const logout = action === 'auth-logout' && secret && appsSession(header).resume === secret;
      if (action === 'auth-login' && (origin || site)) check(sameOrigin, '仅允许同源登录', 403);
      const result =
        action === 'auth-restore'
          ? restoreSession(secret || '', scope)
          : await authenticate(action, header, input, {
              secret, scope, browser: !!(origin || site),
              workbench: sameOrigin && ctx.get('X-ALX-Workbench') === '1',
              ticket: sameOrigin ? ctx.get('X-ALX-Ticket') : ''
            });
      // TLS can terminate at the browser proxy, before Koa sees the request.
      const secure = ctx.secure || (sameOrigin && origin.startsWith('https://'));
      // Only a successful login can mint cookies. Polling and recovery must
      // never overwrite a newer tab's identity, even if responses arrive late.
      if (action === 'auth-login' || action === 'auth-password' || logout) {
        const session = action === 'auth-login' && 'token' in result ? appsSession('Bearer ' + result.token) : undefined;
        const age = session ? Math.ceil(session.maxAge / 1000) : 0;
        const flags = '; HttpOnly; SameSite=Strict; Max-Age=' + age + (secure ? '; Secure' : '');
        const appName = appsCookie(ctx.req.socket.localPort);
        for (const path of ['/apps', '/app']) {
          ctx.append('Set-Cookie', appName + '=' + (session?.value || '') + '; Path=' + path + flags);
        }
        ctx.append('Set-Cookie', name + '=' + (session?.resume || '') + '; Path=/api' + flags);
      }
      const data = action === 'auth-session' && !('member' in result) && input.runtime === true ? { ...result, runtime: listRuntimeApps() } : result;

      ctx.body = { code: 200, message: 'OK', data };

      return;
    }
    requireAdmin(header);
    check(ctx.method === 'GET' || systemActions.has(action), '接口不存在', 404);
    if (action === 'offline-test') {
      const bytes = await body(ctx, 8192);
      requireAdmin(header);
      let sample;
      try {
        sample = JSON.parse(bytes.toString());
      } catch {
        throw new ConsoleError('无效样本');
      }
      check(sample && typeof sample === 'object', '无效样本');
      ctx.body = { code: 200, data: sample.preview === true ? offlineStatus() : await offlineRun(sample) };
      return;
    }
    if (action === 'message-traces' && ctx.method === 'POST') {
      ctx.body = { code: 200, data: traces() };
      return;
    }
    if (action === 'bots') {
      ctx.body = { code: 200, data: await connectionSnapshot(true) };

      return;
    }
    if (ctx.method === 'POST' && ['ops-read', 'logs', 'metrics', 'catalog', 'details', 'package-status'].includes(action)) {
      const bytes = await body(ctx, 16384);

      requireAdmin(header);
      let input;

      try {
        input = JSON.parse(bytes.toString());
      } catch {
        throw new ConsoleError('需要 JSON 对象');
      }
      check(input && typeof input === 'object', '参数错误');
      if (safeMode() && action === 'ops-read') check(['updates', 'backups', 'diff', 'tasks', 'alerts'].includes(input.page), '安全模式禁止执行业务', 403);
      const data =
        action === 'ops-read'
          ? await readOperations(input)
          : action === 'logs'
          ? recentLogs(input)
          : action === 'metrics'
          ? metrics()
          : action === 'catalog'
          ? await catalogItems(input.refresh === true)
          : action === 'details'
          ? await details(input.id)
          : packageStatus();

      ctx.body = { code: 200, data };

      return;
    }
    const data = ctx.method === 'GET' ? state().view : await change(ctx, action);
    requireAdmin(header);

    ctx.body = { code: 200, message: 'OK', data };
  } catch (error) {
    if (!(error instanceof ConsoleError)) {
      logger.error('[console] 操作失败', error instanceof Error ? error.name : 'Error');
    }
    ctx.status = error instanceof ConsoleError ? error.status : 500;
    ctx.body = { code: ctx.status, message: error instanceof ConsoleError ? error.message : '操作失败，请检查配置文件和服务日志', data: null };
  }
}

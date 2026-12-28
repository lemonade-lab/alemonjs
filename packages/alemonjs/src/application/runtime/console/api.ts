import { social } from './social.js';
import { catalogItems, details } from './catalog.js';
import { packageStatus, manage } from './packages.js';
import { installed } from '../load-modules/managed.js';
import { metrics } from './metrics.js';
import { eventNames, eventReplies, saveEventReply } from './event-replies.js';
import { authenticate, requireAdmin } from './auth.js';
import { capabilities, flows, saveFlows } from './workflow-store.js';
import { avatarSource } from './avatar.js';
import { previewFlow, recentFlows, runHook, cancelPending } from './workflow.js';
import { policies, setPolicy } from './permission.js';
import { variableList } from './variables.js';
import { validateCanvas } from './storage.js';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync, rmSync, existsSync, readdirSync, createReadStream, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type KoaRouter from 'koa-router';
import { loadAppPackage, unloadAppPackage, reloadAppPackage, refreshAppPackageOrder } from '../load-modules/loadChild.js';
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
import { atomic, assetFile, assetPattern, check, ConsoleError, content, hash, home, saveRules, upload } from './storage.js';
import { catalog } from './replies.js';
import { exportRules, planImport, commitImport } from './rule-transfer.js';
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
const hookFile = (id: string) => join(home(), 'hooks', hash(id));

function state() {
  const config = settings();
  const { rules } = content(true);
  const responses = [...eventReplies(true).values()];
  const dir = join(home(), 'assets');
  const permissions = policies(true);
  let workflowError = '';
  const workflows = (() => {
    try {
      return flows(true);
    } catch {
      workflowError = 'workflows.json 无法读取，任务已暂停。请检查文件后刷新。';

      return [];
    }
  })();
  const revision = hash(JSON.stringify([config.raw, rules, permissions, workflows, responses, installed()]));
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
      exportablePlugins: configPlugins(config),
      workflows,
      configuredHooks: workflows.filter(w => w.trigger.kind === 'webhook' && existsSync(hookFile(w.id))).map(w => w.id),
      workflowError,
      actions: capabilities().map(({ id, app, title, example }) => ({ id, app, title, example })),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      permissions,
      fields,
      values: config.values,
      apps,
      rules,
      eventNames,
      responses,
      runtime: listRuntimeApps(),
      commands: catalog(),
      variables: variableList(),
      assets: existsSync(dir) ? readdirSync(dir).filter(x => assetPattern.test(x)) : []
    }
  };
}
let writing = false;

async function change(ctx: Context, action: string) {
  check(!writing, '另一个操作正在执行，请稍后刷新', 409);
  writing = true;
  try {
    check(
      [
        'manage',
        'upload',
        'import-preview',
        'import',
        'export',
        'split',
        'merge',
        'config',
        'event-reply',
        'rules',
        'rules-export',
        'rules-preview',
        'rules-import',
        'plugin',
        'permission',
        'workflows',
        'rotate-hook'
      ].includes(action),
      '未知操作'
    );
    const limit =
      action === 'rules-preview' || action === 'rules-import' ? 33 : action === 'upload' ? 5 : action === 'import' || action === 'import-preview' ? 3 : 1;
    const input = await body(ctx, limit * 1024 * 1024);

    requireAdmin(ctx.get('Authorization'));
    const { config, view } = state();

    check(ctx.get('X-Console-Revision') === view.revision, '数据已更新，请刷新后重试', 409);
    let data;

    if (action !== 'upload') {
      try {
        data = JSON.parse(input.toString());
      } catch {
        throw new ConsoleError('请求格式无效');
      }
      check(data && typeof data === 'object', '请求格式无效');
    }
    if (action === 'rules-preview') {
      return planImport(view.rules, data.bundle).entries;
    }
    if (action === 'import-preview') {
      return { names: previewImport(config, data) };
    }
    const selected = action === 'export' || action === 'import' ? transferNames(config, data) : undefined;
    const moved = action === 'split' || action === 'merge' ? configMoveNames(config, action, data) : undefined;

    mkdirSync(home(), { recursive: true, mode: 0o700 });
    const audit = (status: string) =>
      appendFileSync(
        join(home(), 'audit.jsonl'),
        JSON.stringify({
          time: new Date().toISOString(),
          action,
          status,
          apps: moved ?? selected,
          app: ['plugin', 'export', 'import', 'split', 'merge'].includes(action) && config.apps.some(a => a.name === data.name) ? data.name : undefined,
          operation:
            action === 'manage'
              ? data.operation
              : action === 'plugin' && ['options', 'enable', 'disable', 'reload'].includes(data.operation)
              ? data.operation
              : undefined
        }) + '\n',
        { mode: 0o600 }
      );

    audit('start');
    let uploaded: string | undefined;

    try {
      if (action === 'rotate-hook') {
        check(
          view.workflows.some(w => w.id === data.id && w.trigger.kind === 'webhook'),
          '请先保存 Webhook 任务'
        );
        const secret = randomBytes(32).toString('base64url');

        atomic(hookFile(data.id), hash('Bearer ' + secret));
        audit('ok');

        return { secret };
      }
      if (moved) {
        moveConfigs(config, moved, action === 'split');
      } else if (action === 'export' || action === 'import') {
        const yaml = transferConfig(config, action, data, selected);

        if (action === 'export') {
          audit('ok');

          return { yaml };
        }
      } else if (action === 'upload') {
        uploaded = upload(input);
      } else if (action === 'config') {
        configure(config, data);
      } else if (action === 'workflows') {
        check(!view.workflowError, view.workflowError, 409);
        saveFlows(data);
        cancelPending();
        for (const w of view.workflows) {
          if (w.trigger.kind === 'webhook' && !flows().some(n => n.id === w.id && n.trigger.kind === 'webhook')) {
            rmSync(hookFile(w.id), { force: true });
          }
        }
      } else if (action === 'permission') {
        check(view.commands.some(c => c.id === data.id) || (data.permission === null && Object.hasOwn(view.permissions, data.id)), '指令已经变化，请刷新');
        setPolicy(data.id, data.permission);
      } else if (action === 'manage') {
        check(getConfig().value.apps === getConfig().storedValue.apps, '插件列表被启动参数覆盖');
        await manage(data, config);
      } else if (action === 'event-reply') {
        saveEventReply(data);
      } else if (action === 'rules-export') {
        const bundle = exportRules(view.rules, data.triggers);
        audit('ok');
        return bundle;
      } else if (action === 'rules-import') {
        commitImport(view.rules, data.bundle, data.replace);
      } else if (action === 'rules') {
        saveRules(data);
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
          } catch {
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

    return { ...state().view, uploaded, movedCount: moved?.length };
  } finally {
    writing = false;
  }
}
export async function consoleApi(ctx: Context) {
  ctx.set('Cache-Control', 'no-store');
  ctx.set('X-Content-Type-Options', 'nosniff');
  try {
    const hookId = ctx.params.hookId;

    if (hookId) {
      const file = hookFile(hookId);
      const valid = () => {
        if (!existsSync(file)) {
          return false;
        }
        const signature = readFileSync(file);

        return signature.length === 64 && timingSafeEqual(signature, Buffer.from(hash(ctx.get('Authorization'))));
      };

      check(valid(), 'Webhook 令牌无效', 401);
      const bytes = await body(ctx, 16384);
      let payload;

      try {
        payload = JSON.parse(bytes.toString());
      } catch {
        throw new ConsoleError('需要 JSON 对象');
      }
      const job = flows().find(w => w.id === hookId && w.trigger.kind === 'webhook' && w.enabled);

      check(job && valid(), '任务未启用或凭据已更新', 403);
      runHook(job, payload);
      ctx.status = 202;
      ctx.body = { code: 202, message: '已接收' };

      return;
    }
    const { action, id } = ctx.params;
    const header = ctx.get('Authorization');

    if (ctx.method === 'POST' && action?.startsWith('auth-')) {
      check(ctx.is('application/json'), '需要 JSON 请求', 415);
      const bytes = await body(ctx, 4096);
      let input;

      try {
        input = JSON.parse(bytes.toString());
      } catch {
        throw new ConsoleError('需要 JSON 对象');
      }
      const result = await authenticate(action, header, input);
      const data = action === 'auth-session' && input.runtime === true ? { ...result, runtime: listRuntimeApps() } : result;

      ctx.body = { code: 200, message: 'OK', data };

      return;
    }
    requireAdmin(header);
    if (ctx.method === 'POST' && ['metrics', 'catalog', 'details', 'package-status', 'social'].includes(action)) {
      const bytes = await body(ctx, action === 'social' ? 1024 * 1024 : 16384);

      requireAdmin(header);
      let input;

      try {
        input = JSON.parse(bytes.toString());
      } catch {
        throw new ConsoleError('需要 JSON 对象');
      }
      check(input && typeof input === 'object', '参数错误');
      const data =
        action === 'social'
          ? await social(input)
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
    if (ctx.method === 'POST' && ['flow-preview', 'flow-history'].includes(action)) {
      const bytes = await body(ctx, action === 'flow-preview' ? 1024 * 1024 : 16384);
      let request;

      try {
        request = JSON.parse(bytes.toString());
      } catch {
        throw new ConsoleError('工作流参数无效');
      }
      const data = action === 'flow-preview' ? await previewFlow(request) : recentFlows();

      ctx.body = { code: 200, message: 'OK', data };

      return;
    }
    if (ctx.method === 'POST' && action === 'preview') {
      const bytes = await body(ctx, 512 * 1024);
      let data;

      try {
        data = JSON.parse(bytes.toString());
      } catch {
        throw new ConsoleError('无法读取设计图');
      }
      const canvas = validateCanvas(data?.canvas);
      const samples = data.workflow === true ? Object.keys(data.values ?? {}).map(key => ({ key, example: '' })) : variableList();
      const values = Object.fromEntries(
        samples.map(({ key, example }) => {
          const value = data.values?.[key] ?? example;

          check(typeof value === 'string' && value.length <= 16000, '示例值无效');

          return [key, value];
        })
      );
      const { renderCanvas } = await import('./render.js');
      const { png, clipped } = await renderCanvas(canvas, values, avatarSource(values.avatar));

      ctx.set('X-Console-Clipped', String(clipped));
      ctx.type = 'image/png';
      ctx.body = png;

      return;
    }
    if (ctx.method === 'GET' && id) {
      const file = assetFile(id);

      check(existsSync(file), '素材不存在', 404);
      ctx.type = id.split('.').pop();
      ctx.body = createReadStream(file);

      return;
    }
    const data = ctx.method === 'GET' ? state().view : await change(ctx, action);

    ctx.body = { code: 200, message: 'OK', data };
  } catch (error) {
    if (!(error instanceof ConsoleError)) {
      logger.error('[console] 操作失败', error instanceof Error ? error.name : 'Error');
    }
    ctx.status = error instanceof ConsoleError ? error.status : 500;
    ctx.body = { code: ctx.status, message: error instanceof ConsoleError ? error.message : '操作失败，请检查配置文件和服务日志', data: null };
  }
}

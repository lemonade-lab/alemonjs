import { pluginErrors } from './plugin-errors.js';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import module from 'node:module';
import type { Server } from 'node:http';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { answerConsoleCheck, grantWorkbenchLogin } from './console/auth.js';
import { boundPort, listenHttp } from './http-server.js';
import { normalizeAppsConfig } from '../../common/apps-config.js';
import { getConfig } from '../../common/config.js';
import { getRuntimeApp } from './store.js';
import { createInspection } from './workbench-inspection.js';

type Command = {
  action: string;
  port?: number;
  scope?: string;
  package?: string;
  instance?: string;
  traceId?: string;
  requires?: { node?: string; bun?: string; alemonjs?: string };
  target?: { botId: string; destination: string; channel: boolean; confirm: boolean };
};

export function startRuntimeControl() {
  const kind
    = process.env.ALEMON_RUNTIME_KIND === 'sandbox'
      ? 'sandbox'
      : process.env.ALEMON_RUNTIME_KIND === 'dev' || process.env.npm_lifecycle_event === 'dev' || process.env.NODE_ENV === 'development'
      ? 'dev'
      : 'app';
  const inspect = createInspection();
  const canReload = kind !== 'sandbox' && typeof (module as typeof module & { registerHooks?: unknown }).registerHooks === 'function';
  const instance = randomBytes(16).toString('hex');
  const manager = process.env.pm_id !== undefined ? 'pm2' : 'foreground';
  let active: Server | undefined;
  let disposed = false;
  let queue = Promise.resolve();
  const publish = (port: number) => {
    process.env._serverPort = port ? String(port) : '';
    if (process.connected) {
      process.send?.({ type: port ? 'server_ready' : 'server_stopped', port, protocolVersion: 'v2' });
    }
    if (port) {
      logger.info(`应用服务器: http://127.0.0.1:${port}`);
    }
  };
  const execute = async ({ action, port = 0, scope }: Command, configured: boolean) => {
    if (disposed) {
      throw Error('服务正在退出');
    }
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw Error('应用端口无效');
    }
    if (kind === 'sandbox' && action !== 'server.status') { throw Error('测试实例不提供应用管理服务'); }
    if (action === 'console.authorize') {
      if (!active || port !== boundPort(active)) { throw Error('应用实例已变更'); }

      return { success: true, running: true, port, ticket: grantWorkbenchLogin(scope) };
    }
    if (action === 'server.stop') {
      active?.close();
      active = undefined;
      publish(0);
    } else if (action === 'server.start' || action === 'server.change') {
      if (!active || (action === 'server.change' && port !== boundPort(active))) {
        const next = await listenHttp(port, !configured, configured && ['1', 'true'].includes(process.env.autoPort));

        if (disposed) {
          next.close();
          throw Error('服务正在退出');
        }
        const previous = active;

        active = next;
        publish(boundPort(next));
        previous?.close();
      }
    } else if (action !== 'server.status') {
      throw Error('不支持的控制指令');
    }

    return {
      success: true,
      running: !!active,
      port: active ? boundPort(active) : 0,
      protocol: 1,
      capabilities: kind === 'sandbox'
        ? []
        : ['server.start', 'server.change', 'server.stop', 'console.authorize', 'workbench.health', 'workbench.inspect', 'workbench.diagnose', 'workbench.compare', 'workbench.check', 'workbench.resources', 'workbench.errors', ...(canReload ? ['plugin.reload'] : [])],
      pid: process.pid,
      parent: process.ppid,
      kind,
      manager,
      instance,
      cbpPort: Number(process.env.port || 0)
    };
  };
  // Plugin lifecycle hooks may be slow. Keep status and port control responsive.
  const reloading = new Set<string>();
  const reloadPlugin = async (command: Command) => {
    if (disposed || command.instance !== instance) { throw Error('机器人实例已变更，请重新检查'); }
    const name = command.package;

    if (typeof name !== 'string' || !name || name === 'main') { throw Error('请选择一个已启用的插件'); }
    const app = getRuntimeApp(name);

    if (app?.kind !== 'plugin') { throw Error('当前实例没有此插件'); }
    if (reloading.has(name)) { throw Error('该插件正在重载，请稍后检查状态'); }
    const config = getConfig();

    if (config.value.apps !== config.storedValue.apps) { throw Error('插件列表被启动参数覆盖'); }
    if (!app.enabled || !normalizeAppsConfig(config.value.apps).some(item => item.name === name && item.enabled)) {
      throw Error('插件未启用，请先检查插件配置');
    }
    if (app.status !== 'ready' && app.status !== 'failed') { throw Error('插件当前状态不允许重载'); }
    reloading.add(name);
    try {
      const { reloadAppPackage } = await import('./load-modules/loadChild.js');

      if (disposed) { throw Error('服务正在退出'); }
      const result = await reloadAppPackage(name);

      return { success: true, instance, pid: process.pid, package: name, status: result.status };
    } catch (error) {
      logger.error('插件热重载失败', name, error);
      throw Error('插件重载失败，请检查插件入口、生命周期及机器人日志');
    } finally {
      reloading.delete(name);
    }
  };
  // Serialize both startup paths so simultaneous opens share one listener.
  const request = (command: Command, configured = false) => {
    if (command.action === 'workbench.errors' && kind !== 'sandbox') {
      if (disposed || command.instance !== instance) { return Promise.reject(Error('机器人实例已变更')); }
      const name = command.package;

      if (name !== undefined && (typeof name !== 'string' || name.length > 214 || !/^(?:@[a-zA-Z0-9][\w.-]*\/)?[a-zA-Z0-9][\w.-]*$/.test(name))) {
        return Promise.reject(Error('插件包名无效'));
      }

      return Promise.resolve({ success: true, instance, errors: pluginErrors(name) });
    }
    if (command.action === 'workbench.resources' && kind !== 'sandbox') {
      return import('./workbench-resources.js').then(api => {
        if (disposed || command.instance !== instance) { throw Error('机器人实例已变更'); }
        if (command.requires) { return { success: true, instance, incompatible: api.incompatible(command.requires) }; }

        return { success: true, instance, resources: api.resources(command.package) };
      }).catch(() => { throw Error('无法读取插件资源'); });
    }
    if (command.action === 'workbench.check' && kind !== 'sandbox') {
      return import('./workbench-checks.js').then(async api => {
        if (disposed || command.instance !== instance) { throw Error('机器人实例已变更'); }
        const result = { success: true, instance };

        if (command.scope === 'duplicates') { return { ...result, duplicates: api.duplicateChecks() }; }
        if (command.scope === 'container') {
          const address = active?.address();

          return { ...result, container: await api.containerChecks(active ? boundPort(active) : 0, typeof address === 'object' ? address?.address : undefined) };
        }
        if (command.scope === 'image') { return { ...result, image: await api.imageChecks(command.target) }; }
        throw Error('未知自检类型');
      }).catch(() => { throw Error('自检未完成，请检查实例、目标或稍后重试'); });
    }
    if (command.action === 'workbench.compare' && kind !== 'sandbox') {
      return import('./workbench-comparison.js').then(api => {
        if (disposed || command.instance !== instance) { throw Error('机器人实例已变更'); }
        const result = { success: true, instance };

        if (command.scope === 'config') { return { ...result, configDiff: api.compareConfig(inspect().restartKeys, active ? boundPort(active) : 0) }; }
        if (command.scope === 'conflicts') { return { ...result, ...api.commandConflicts() }; }
        if (command.scope === 'environment') { return { ...result, environment: api.environmentSnapshot() }; }
        throw Error('未知诊断类型');
      }).catch(() => { throw Error('无法比较当前实例'); });
    }
    if (command.action === 'workbench.diagnose' && kind !== 'sandbox') {
      return import('./workbench-diagnostics.js').then(({ pluginHealth, messageHealth }) => {
        if (disposed || command.instance !== instance) { throw Error('机器人实例已变更'); }
        if (command.package !== undefined && !/^(?:@[a-zA-Z0-9][\w.-]*\/)?[a-zA-Z0-9][\w.-]*$/.test(command.package)) { throw Error('插件包名无效'); }
        if (command.traceId !== undefined) { return { success: true, instance, messages: messageHealth(command.traceId) }; }

        return { success: true, instance, plugins: pluginHealth(command.package) };
      }).catch(() => { throw Error('无法读取当前实例的诊断信息'); });
    }
    if (command.action === 'plugin.reload' && canReload) { return reloadPlugin(command); }
    if (command.action === 'workbench.inspect' && kind !== 'sandbox') {
      return Promise.resolve({ success: true, running: false, port: 0, instance, inspection: inspect() });
    }
    if (command.action === 'workbench.health' && kind !== 'sandbox') {
      return import('./console/connections.js').then(async ({ workbenchHealth }) => ({
        success: true,
        running: false,
        port: 0,
        instance,
        health: await workbenchHealth()
      }));
    }
    const result = queue.then(() => execute(command, configured));

    queue = result.then(
      () => {},
      () => {}
    );

    return result;
  };

  if (process.send) {
    process.on('message', answerConsoleCheck);
  }
  if (process.env.serverPort) {
    void request({ action: 'server.start', port: Number(process.env.serverPort) }, true).catch(error => logger.error('创建应用服务器失败', error));
  }
  let close: () => void;

  try {
    close = openChannel(request);
  } catch (error) {
    logger.warn('运行时控制通道不可用', error);
  }

  return () => {
    disposed = true;
    close?.();
    active?.close();
    process.off('message', answerConsoleCheck);
  };
}

function openChannel(request: (input: Command) => Promise<unknown>) {
  const windows = process.platform === 'win32';
  const root = realpathSync.native(process.env.ALEMON_RUNTIME_KIND === 'sandbox' ? process.env.ALEMON_TEST_PROJECT : process.cwd());
  const key = createHash('sha256')
    .update(windows ? root.toLowerCase() : root)
    .digest('hex')
    .slice(0, 20);
  // A slow sandbox must not delay primary application discovery.
  const dir = join(homedir(), '.alemonjs', process.env.ALEMON_RUNTIME_KIND === 'sandbox' ? 'test' : 'run', key);

  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);

  if (!stat.isDirectory() || (!windows && (stat.uid !== process.getuid() || stat.mode & 0o077))) {
    throw Error('控制目录权限异常');
  }
  const id = randomBytes(12).toString('hex');
  const file = join(dir, id);
  const secret = windows ? randomBytes(32).toString('hex') : undefined;
  const endpoint = windows ? '\\\\.\\pipe\\alemonjs-' + id : file;

  if (!windows && Buffer.byteLength(file) > (process.platform === 'darwin' ? 103 : 107)) {
    throw Error('控制通道路径过长');
  }
  const server = createServer(socket => {
    socket.setTimeout(5000, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    let input = '';

    socket.setEncoding('utf8');
    const read = (chunk: string) => {
      input += chunk;
      if (input.length > 1024) {
        return socket.destroy();
      }
      if (!input.includes('\n')) {
        return;
      }
      socket.off('data', read);
      const reply = (value: unknown) => socket.end(JSON.stringify(value) + '\n');

      try {
        const command = JSON.parse(input);

        if (windows && command.secret !== secret) {
          return socket.destroy();
        }
        if (command.action === 'plugin.reload' || command.action === 'workbench.check') { socket.setTimeout(65000); }
        void request(command).then(reply, error => reply({ success: false, error: error.message }));
      } catch {
        reply({ success: false, error: '无效请求' });
      }
    };

    socket.on('data', read);
  });
  const cleanup = () => {
    try {
      rmSync(file, { force: true });
    } catch {
      // An unreachable marker is ignored by discovery after shutdown.
    }
  };

  server.on('error', error => logger.warn('运行时控制通道不可用', error));
  server.listen(endpoint, () => {
    try {
      if (windows) {
        writeFileSync(file, secret, { flag: 'wx' });
      } else {
        chmodSync(file, 0o600);
      }
      process.once('exit', cleanup);
    } catch (error) {
      server.close();
      logger.warn('控制通道初始化失败', error);
    }
  });
  server.unref();

  return () => {
    server.close();
    process.off('exit', cleanup);
    cleanup();
  };
}

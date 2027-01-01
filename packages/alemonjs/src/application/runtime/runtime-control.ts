import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { answerConsoleCheck, grantWorkbenchLogin } from './console/auth.js';
import { boundPort, listenHttp } from './http-server.js';
import { createInspection } from './workbench-inspection.js';

type Command = { action: string; port?: number; scope?: string };

export function startRuntimeControl() {
  const kind
    = process.env.ALEMON_RUNTIME_KIND === 'sandbox'
      ? 'sandbox'
      : process.env.ALEMON_RUNTIME_KIND === 'dev' || process.env.npm_lifecycle_event === 'dev' || process.env.NODE_ENV === 'development'
      ? 'dev'
      : 'app';
  const inspect = createInspection();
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
      capabilities: kind === 'sandbox' ? [] : ['server.start', 'server.change', 'server.stop', 'console.authorize', 'workbench.health', 'workbench.inspect'],
      pid: process.pid,
      parent: process.ppid,
      kind,
      manager,
      instance,
      cbpPort: Number(process.env.port || 0)
    };
  };
  // Serialize both startup paths so simultaneous opens share one listener.
  const request = (command: Command, configured = false) => {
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

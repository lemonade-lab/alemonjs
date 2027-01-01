import { canStartHttpServer, trackHttpServer } from '../../common/http-drain.js';
import { safeMode } from './health.js';
import type { Server } from 'node:http';
import Koa from 'koa';
import koaCors from '@koa/cors';
import MessageRouter from './http/routers/router.js';
import { ResultCode } from '../../common/variable.js';

export async function listenHttp(port: number, local: boolean, autoPort = false): Promise<Server> {
  const app = new Koa();

  if (safeMode()) {
    app.use(async (ctx, next) => {
      const allowed
        = ctx.path === '/' || ctx.path.startsWith('/assets/') || ctx.path.startsWith('/health/') || /^\/api\/(system|console)\/[a-z-]+$/.test(ctx.path);

      if (!allowed) {
        ctx.status = 403;

        return;
      }
      await next();
    });
  }
  app.use(MessageRouter.routes());
  app.use(MessageRouter.allowedMethods());
  app.use(
    koaCors({
      origin: '*',
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE']
    })
  );

  for (let current = port; ; current++) {
    if (!canStartHttpServer()) {
      throw Error('服务正在退出');
    }
    try {
      return await new Promise<Server>((resolve, reject) => {
        const ready = () => {
          server.off('error', reject);
          server.on('error', error => logger.error('应用服务器异常', error));
          resolve(server);
        };
        const server = local ? app.listen(current, '127.0.0.1', ready) : app.listen(current, ready);

        trackHttpServer(server);
        server.once('error', reject);
      });
    } catch (error) {
      if (!autoPort || current >= 65535 || (error as NodeJS.ErrnoException).code !== 'EADDRINUSE') {
        throw error;
      }
      logger.warn({ code: ResultCode.Warn, message: `应用服务器端口 ${current} 已被占用，尝试使用端口 ${current + 1}` });
      await new Promise(resolve => setImmediate(resolve));
    }
  }
}

export function boundPort(server: Server) {
  const address = server.address();

  if (!address || typeof address === 'string') {
    throw Error('应用端口未监听');
  }

  return address.port;
}

export const createServer = (port, listeningListener) => {
  const autoPort = process.env.autoPort === 'true' || process.env.autoPort === '1';

  void listenHttp(Number(port), safeMode(), autoPort)
    .then(server => listeningListener?.(boundPort(server)))
    .catch(error => {
      if (safeMode()) {
        process.exitCode = 1;
      }
      logger.error({ code: ResultCode.FailInternal, message: '创建应用服务器失败', data: error });
    });
};

import { canStartHttpServer, trackHttpServer } from '../../common/http-drain.js';
import { safeMode } from './health.js';
import Koa from 'koa';
import koaCors from '@koa/cors';
import MessageRouter from './http/routers/router.js';
import { ResultCode } from '../../common/variable.js';

export const createServer = (port, listeningListener) => {
  let currentPort = Number(port);
  const autoPort = process.env.autoPort === 'true' || process.env.autoPort === '1';

  const start = () => {
    if (!canStartHttpServer()) {
      return;
    }
    const app = new Koa();

    if (safeMode())
      app.use(async (ctx, next) => {
        const allowed =
          ctx.path === '/' || ctx.path.startsWith('/assets/') || ctx.path.startsWith('/health/') || /^\/api\/(system|console)\/[a-z-]+$/.test(ctx.path);
        if (!allowed) {
          ctx.status = 403;
          return;
        }
        await next();
      });
    app.use(MessageRouter.routes());
    app.use(MessageRouter.allowedMethods());
    app.use(
      koaCors({
        origin: '*',
        allowMethods: ['GET', 'POST', 'PUT', 'DELETE']
      })
    );
    const listen = () => listeningListener?.(currentPort);
    const server = safeMode() ? app.listen(currentPort, '127.0.0.1', listen) : app.listen(currentPort, listen);

    trackHttpServer(server);
    server.on('error', (error: NodeJS.ErrnoException) => {
      if (safeMode()) process.exitCode = 1;
      if (error.code === 'EADDRINUSE' && autoPort) {
        logger.warn({
          code: ResultCode.Warn,
          message: `应用服务器端口 ${currentPort} 已被占用，尝试使用端口 ${currentPort + 1}`,
          data: error.message
        });
        currentPort++;
        setTimeout(start, 0);

        return;
      }

      logger.error({
        code: ResultCode.FailInternal,
        message: error.code === 'EADDRINUSE' ? `应用服务器端口 ${currentPort} 已被占用，请检查是否有其他服务在运行` : '创建应用服务器失败',
        data: error
      });
    });
  };

  start();
};

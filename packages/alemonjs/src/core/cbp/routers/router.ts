import { checkConsoleAccess } from '../../process/console-access.js';
import { translate } from '../../../common/i18n.js';
import KoaRouter from '@koa/router';
import hello from './hello.html';

const router = new KoaRouter({
  prefix: '/'
});

router.get('/', ctx => {
  ctx.status = 200;
  ctx.set('Content-Type', 'text/html; charset=utf-8');
  ctx.body = hello;
});

// Only the static welcome page is public on the CBP HTTP listener.
router.all('{*guardPath}', async (ctx, next) => {
  ctx.set('Cache-Control', 'no-store');
  if (!(await checkConsoleAccess(ctx.get('Authorization')))) {
    ctx.status = 401;
    ctx.body = { code: 401, message: '请重新登录管理面板', data: null };

    return;
  }
  await next();
});

// 响应服务在线
router.get('api/online', ctx => {
  ctx.status = 200;
  ctx.body = {
    code: 200,
    message: translate('http.online'),
    data: {
      port: process.env._port ? Number(process.env._port) : null,
      serverPort: process.env._serverPort ? Number(process.env._serverPort) : null
    }
  };
});

export { router as default };

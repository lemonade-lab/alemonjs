import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import Router from '@koa/router';
export async function mount(dir, name = 'sample', beforeWrite) {
  const { registerRuntimeApp, setRuntimeAppKoaRouters } = await import('alemonjs');
  const { registerPanelRoutes, requirePanelSession } = await import('alemonjs/panel');
  const rootDir = join(dir, name);
  mkdirSync(join(rootDir, 'dist'), { recursive: true });
  writeFileSync(join(rootDir, 'package.json'), '{}');
  writeFileSync(join(rootDir, 'dist/index.html'), '<h1>示例工作区</h1>');
  const router = new Router();
  router.get('/api/view', ctx => {
    ctx.body = { ok: true };
  });
  router.post('/api/write', async ctx => {
    try {
      requirePanelSession(ctx, 'edit');
      if (beforeWrite) await beforeWrite();
      ctx.body = requirePanelSession(ctx, 'edit');
    } catch (error) {
      if (error.status !== 401 && error.status !== 403) throw error;
      ctx.status = error.status;
    }
  });
  router.post('/api/secret', ctx => {
    ctx.body = 'private';
  });
  registerPanelRoutes(router, { 'GET /api/view': 'read', 'POST /api/write': 'edit' }, { edit: { label: '编辑条目', group: '内容' } });
  registerRuntimeApp({
    name,
    kind: 'plugin',
    enabled: true,
    status: 'ready',
    rootDir,
    mainPath: join(rootDir, 'index.js'),
    capabilities: { web: true, httpApi: true, panelTitle: name === 'sample' ? '示例应用' : '其他应用' }
  });
  setRuntimeAppKoaRouters(name, router);
}

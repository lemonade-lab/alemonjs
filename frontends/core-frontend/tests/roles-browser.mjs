// Run against built core + dist. All writes go to a disposable local instance.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const cli = join(dirname(require.resolve('@playwright/cli/package.json')), 'playwright-cli.js');
const Koa = createRequire(new URL('../../../packages/alemonjs/package.json', import.meta.url))('koa');
const dir = mkdtempSync(join(tmpdir(), 'console-ui-'));
const session = 'ui-' + process.pid;
const password = randomUUID().replaceAll('-', '');
const run = async (...args) => {
  const { stdout } = await promisify(execFile)(process.execPath, [cli, '-s=' + session, ...args], { cwd: dir, timeout: 120000 });
  if (stdout.includes('### Error')) throw Error(stdout.split('### Error')[1].split('###')[0].slice(0, 750).replaceAll(password, '[private]'));
  return stdout;
};

let server;
try {
  process.env.CFG_PATH = join(dir, 'test.yaml');
  writeFileSync(process.env.CFG_PATH, 'apps: [demo-plugin]\n');
  const { consoleSession } = await import('../../../packages/alemonjs/tests/console-session.mjs');
  const { authenticate } = await import('../../../packages/alemonjs/lib/application/runtime/console/auth.js');
  const router = (await import('../../../packages/alemonjs/lib/application/runtime/http/routers/router.js')).default;
  await authenticate('auth-password', 'Bearer ' + (await consoleSession()), { password });
  const { mount } = await import('../../../packages/alemonjs/tests/role-fixture.mjs');
  await mount(dir);
  await mount(dir, 'other');
  server = new Koa().use(router.routes()).listen(0, '127.0.0.1');
  await once(server, 'listening');
  await run('open', 'http://127.0.0.1:' + server.address().port + '/', '--browser=chrome');
  const script = join(dir, 'check.js');
  writeFileSync(script, 'async page=>(' + verify.toString() + ')(page,' + JSON.stringify(password) + ')', { mode: 0o600 });
  const output = await run('run-code', '--filename=' + script);
  if (!output.startsWith('### Result\n"passed')) throw Error('Browser check did not finish');
  console.log(output.split('\n')[1]);
} finally {
  await run('close').catch(() => {});
  server?.close();
  const { getConfig, shutdownLogger } = await import('alemonjs');
  getConfig().dispose();
  await shutdownLogger();
  rmSync(dir, { recursive: true, force: true });
}

async function verify(page, secret) {
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const check = (ok, label) => {
    if (!ok) throw Error(label);
  };
  const text = (name, root = page) => root.getByText(name, { exact: true });
  const navigate = async name => text(name, page.locator('nav .links')).click();
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.locator('#credential').fill(secret);
  await text('登录').click();
  await page.locator('nav').waitFor();
  await navigate('角色与权限');
  await text('新建角色').click();
  await page.getByPlaceholder('例如 内容编辑').fill('编辑员');
  await text('示例应用', page.locator('.roleApp')).click();
  await text('编辑条目').click();
  await page.setViewportSize({ width: 360, height: 780 });
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile overflow');
  await text('保存角色').click();
  await page.setViewportSize({ width: 1366, height: 840 });
  await text('编辑员').waitFor();
  await text('成员 0').click();
  await text('添加成员').click();
  await page.getByLabel('成员账号').fill('operator');
  await page.getByPlaceholder('至少 8 个字符').fill(secret);
  await text('保存成员').click();
  await text('operator').waitFor();
  const context = await page.context().browser().newContext();
  const user = await context.newPage();
  user.setDefaultTimeout(6000);
  await user.goto(page.url());
  await user.locator('#credential').waitFor();
  const oldAdmin = await context.newPage();
  oldAdmin.setDefaultTimeout(5000);
  await oldAdmin.goto(page.url());
  await oldAdmin.locator('#credential').fill(secret);
  await text('登录', oldAdmin).click();
  await oldAdmin.locator('nav').waitFor();
  // The pre-opened login form switches this browser from admin to member.
  await text('成员登录', user).click();
  await user.locator('#memberName').fill('operator');
  await user.locator('#credential').fill(secret);
  await text('登录', user).click();
  await user.frameLocator('iframe').getByText('示例工作区').waitFor({ timeout: 7000 });
  await oldAdmin.locator('#credential').waitFor();
  await oldAdmin.reload();
  await oldAdmin.frameLocator('iframe').getByText('示例工作区').waitFor();
  check((await oldAdmin.locator('nav .links button').count()) === 1, 'old admin restored wrong identity');
  await oldAdmin.close();
  await user.reload();
  await user.frameLocator('iframe').getByText('示例工作区').waitFor({ timeout: 7000 });
  check((await user.locator('nav .links button').count()) === 1, 'member application isolation');
  const write = () => user.evaluate(async () => (await fetch('/apps/sample/api/write', { method: 'POST' })).status);
  check((await write()) === 200, 'authorized write');
  await text('编辑成员').click();
  await text('启用账号').click();
  await text('保存成员').click();
  await page.getByText(/已停用/).waitFor();
  check((await write()) === 401, 'account revocation');
  await user.reload();
  await user.locator('#credential').waitFor();
  await context.close();
  check(!errors.length, errors.join(','));
  return 'passed role editor, member login, mobile, app isolation, write and revocation';
}

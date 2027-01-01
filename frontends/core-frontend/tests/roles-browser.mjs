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
  const navigate = async name => {
    const link = page.locator('nav .links').getByRole('button', { name, exact: true });
    if (!(await link.isVisible())) await page.getByLabel('筛选导航').fill(name);
    await link.click();
  };
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.locator('#credential').fill(secret);
  await text('登录').click();
  await page.locator('nav').waitFor();
  await page.route(
    '**/api/console/auth-roles',
    async route => {
      const response = await route.fetch();
      const json = await response.json();
      const sample = json.data.apps.find(app => app.name === 'sample');
      sample.permissions.push({ id: 'hidden', label: '其他权限', group: '更多操作' });
      await route.fulfill({ response, json });
    },
    { times: 1 }
  );
  await navigate('角色与权限');
  await text('新建角色').click();
  const initialViewport = page.viewportSize();
  for (const width of [1366, 1050, 1049, 501, 500, 375, 341, 340, 320]) {
    await page.setViewportSize({ width, height: 650 });
    check(await text('保存角色').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight), 'save role outside viewport ' + width);
    const gaps = await page.locator('.roleForm').evaluate(form => {
      const boxes = Array.from(form.children, child => child.getBoundingClientRect()).filter(rect => rect.height);
      return boxes.slice(1).map((box, i) => box.top - boxes[i].bottom);
    });
    const expected = width <= 340 ? 8 : width <= 500 ? 12 : 16;
    check(gaps.length >= 2 && gaps.every(gap => Math.abs(gap - expected) < 1), 'role gaps ' + width + ' ' + gaps);
  }
  await page.setViewportSize(initialViewport);
  await page.getByPlaceholder('例如 内容编辑').fill('编辑员');
  await text('示例应用', page.locator('.roleApp')).click();
  const search = page.getByLabel('搜索应用和操作');
  await search.fill('不存在的操作');
  await text('没有匹配的应用或操作').waitFor();
  await search.fill('编辑条目');
  await page.locator('.roleApp[data-authorized=true]').getByRole('button', { name: '操作权限' }).click();
  await text('选择匹配操作').click();
  await page.keyboard.press('Escape');
  await search.fill('');
  await page.locator('.roleApp[data-authorized=true]').getByRole('button', { name: '操作权限' }).click();
  check(!(await page.getByLabel('其他权限', { exact: true }).isChecked()), 'permission filter granted hidden action');
  check(await page.getByLabel('编辑条目', { exact: true }).isChecked(), 'visible permission missing');
  await text('编辑条目').click();
  await text('编辑条目').click();
  await page.setViewportSize({ width: 360, height: 780 });
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile overflow');
  await page.keyboard.press('Escape');
  await text('保存角色').click();
  await page.setViewportSize({ width: 1366, height: 840 });
  await text('编辑员').waitFor();
  await page.setViewportSize({ width: 320, height: 650 });
  check(
    await page.locator('.role-tabs').evaluate(tabs => {
      const add = tabs.nextElementSibling.getBoundingClientRect();
      const group = tabs.getBoundingClientRect();
      return add.height >= 44 && add.top >= group.top && add.bottom <= group.bottom && add.left >= group.right;
    }),
    'compact role controls wrapped'
  );
  check(
    await page
      .locator('.role-list .roleItem')
      .first()
      .evaluate(row => {
        const title = row.querySelector('strong');
        return row.scrollWidth <= row.clientWidth && parseFloat(getComputedStyle(title).fontSize) <= 16;
      }),
    'role row overflow or oversized title'
  );
  await page.setViewportSize({ width: 1366, height: 840 });
  await text('成员 0').click();
  await text('添加成员').click();
  await page.setViewportSize({ width: 320, height: 650 });
  check(await text('保存成员').evaluate(el => el.getBoundingClientRect().bottom <= innerHeight), 'save member outside viewport');
  await page.getByLabel('成员账号').fill('operator');
  await page.getByPlaceholder('至少 8 个字符').fill('short');
  check(await text('保存成员').isDisabled(), 'short member password allowed');
  await page.getByPlaceholder('至少 8 个字符').fill(secret);
  await text('保存成员').click();
  await text('operator').waitFor();
  await page.setViewportSize({ width: 1366, height: 840 });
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

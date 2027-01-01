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
  const alert = page.getByRole('alertdialog');
  const answer = async name => {
    await text(name, alert).click();
    await alert.waitFor({ state: 'hidden' });
  };
  const save = page.getByRole('button', { name: '保存配置 · 1' });
  const guard = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await page.setViewportSize({ width: 1366, height: 840 });
  // Both login forms were opened before either tab had a session.
  const second = await page.context().newPage();
  second.setDefaultTimeout(5000);
  await second.goto(page.url());
  await second.locator('#credential').fill(secret);
  await page.getByLabel('显示密码').click();
  check((await page.locator('#credential').getAttribute('type')) === 'text', 'password preview');
  await page.getByLabel('隐藏密码').click();
  check((await page.locator('#credential').getAttribute('type')) === 'password', 'password masking');
  await page.locator('#credential').fill(secret);
  await text('登录').click();
  await page.locator('nav').waitFor();
  await text('登录', second).click();
  await second.locator('nav').waitFor();
  await page.locator('#credential').waitFor();
  await second.close();
  await page.reload();
  await page.locator('nav').waitFor();
  const app = { id: 'test', name: '测试应用', installMode: 'npm', subtype: '功能', description: '测试说明', ownerLogin: '作者', packageName: 'test' };
  await page.route('**/api/system/catalog', route => route.fulfill({ json: { data: [app] } }));
  await page.route('**/api/system/package-status', route =>
    route.fulfill({
      json: {
        data: {
          installed: [{ ...app, active: { version: '1.0', revision: '1.0' }, previous: { version: '0.9', revision: '0.9' }, source: 'npm' }],
          stage: '',
          history: [{ name: '测试应用', operation: 'update', time: Date.now(), outcome: '成功', phase: '完成', version: '1.0' }]
        }
      }
    })
  );
  await page.route('**/api/system/details', route => route.fulfill({ json: { data: { item: app, versions: ['2.0', '1.0'], markdown: '', warning: '' } } }));
  let reconnected = false;
  await page.route('**/api/system/bots', route =>
    route.fulfill({
      json: {
        data: [
          {
            Platform: 'qq-bot',
            BotId: 'a',
            state: reconnected ? 'ready' : 'offline',
            canReconnect: true,
            health: { exchange: false, heartbeat: reconnected, capabilities: { sendPrivate: true } }
          },
          { Platform: 'other', BotId: 'b', state: 'ready', canReconnect: false }
        ]
      }
    })
  );
  await page.route('**/api/system/reconnect', async route => {
    const body = route.request().postDataJSON();
    check(body.Platform === 'qq-bot' && body.BotId === 'a', 'wrong reconnect target');
    reconnected = true;
    const state = await page.request.get(new URL('/api/system/state', page.url()).href, {
      headers: { Authorization: route.request().headers().authorization }
    });
    await route.fulfill({ response: state });
  });
  check((await page.locator('nav .links button').count()) === 27, 'unexpected framework pages without operations plugin');
  for (const name of ['自定义指令', '自动化工作流', '素材库', '好友管理', '事件响应']) {
    check(!(await text(name).count()), 'unexpected operations entry: ' + name);
  }
  await page.locator('main svg[aria-label*="趋势"]').first().waitFor();
  const initial = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .filter(e => new URL(e.name).pathname.startsWith('/assets/'))
      .map(e => new URL(e.name).pathname)
  );
  check(
    initial.includes('/assets/index.js') &&
      initial.includes('/assets/index.css') &&
      initial.every(path => ['/assets/index.js', '/assets/index.css', '/assets/lemon.svg', '/assets/console-bot.svg'].includes(path)),
    'Unexpected initial downloads ' + initial
  );
  const sidebar = page.locator('nav[data-slot=sidebar]');
  await text('展开全部').click();
  check((await page.locator('.quick-actions button').count()) === 26, 'incomplete quick actions');
  await text('收起').click();
  check((await page.locator('.quick-actions button').count()) === 4, 'expected four shortcuts');
  await sidebar.getByLabel('进入工作台').click();
  const surface = el => {
    const style = getComputedStyle(el);
    return [style.backgroundColor, style.color, style.boxShadow, el.offsetWidth, el.offsetHeight];
  };
  const hovered = async target => {
    await target.hover();
    await target.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    return target.evaluate(surface);
  };
  const currentRow = sidebar.locator('.links [aria-current=page]');
  const selectedFill = (await currentRow.evaluate(surface))[0];
  const otherRow = sidebar.locator('.links button[aria-label="性能监控"]');
  const beforeHover = await otherRow.evaluate(surface);
  const afterHover = await hovered(otherRow);
  check(afterHover[0] !== beforeHover[0] && afterHover[0] !== selectedFill, 'hover must differ from idle and current');
  check(afterHover.slice(1).join() === beforeHover.slice(1).join(), 'hover changed text, shadow or row size');
  check((await hovered(currentRow))[0] === selectedFill, 'current row lost selection on hover');
  for (const selector of ['.quick-actions button', '.trend-tabs button[aria-pressed=false]', '.rail button[aria-pressed=false]']) {
    check((await hovered(page.locator(selector).first()))[0] === afterHover[0], 'inconsistent hover ' + selector);
  }
  const initialTheme = await page.locator('html').getAttribute('data-theme');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => (document.documentElement.dataset.theme = t), theme);
    const background = await hovered(otherRow);
    const selected = await hovered(currentRow);
    const colors = await page.evaluate(() => {
      const probe = document.createElement('span');
      document.body.append(probe);
      const result = ['--row-hover', '--row-current', '--raised'].map(token => {
        probe.style.backgroundColor = 'var(' + token + ')';
        return getComputedStyle(probe).backgroundColor;
      });
      probe.remove();
      return result;
    });
    check(background[0] === colors[0] && selected[0] === colors[1] && selected[0] !== background[0], theme + ' navigation feedback');
    check((await page.locator('.console-bar').evaluate(surface))[0] === colors[2], theme + ' account bar');
  }
  await page.evaluate(t => (document.documentElement.dataset.theme = t), initialTheme);
  const navSearch = sidebar.getByLabel('筛选导航');
  await navSearch.fill('性能监控');
  await navSearch.press('ArrowDown');
  check(await otherRow.evaluate(el => el === document.activeElement), 'filtered navigation did not focus the result');
  await page.keyboard.press('Escape');
  check(await navSearch.evaluate(el => !el.value && el === document.activeElement), 'escape did not restore navigation search');
  await sidebar.getByLabel('筛选导航').fill('无此功能');
  await text('没有匹配的页面').waitFor();
  await sidebar.getByLabel('筛选导航').press('Escape');
  const fullWidth = (await sidebar.boundingBox()).width;
  await page.getByRole('button', { name: '收起侧栏' }).press('Enter');
  check((await sidebar.boundingBox()).width < fullWidth, 'sidebar did not collapse');
  await sidebar.getByRole('button', { name: '运行概览' }).click();
  await page.setViewportSize({ width: 375, height: 812 });
  await sidebar.locator('.menu').click();
  const drawer = page.getByRole('dialog', { name: '导航' });
  await text('应用管理', drawer).waitFor();
  await drawer.locator('[aria-current="page"]:focus').waitFor();
  const mobileFilter = drawer.getByLabel('搜索导航');
  await drawer.evaluate(el => (el.scrollTop = el.scrollHeight));
  check(await mobileFilter.evaluate(el => el.getBoundingClientRect().top >= 0), 'drawer search scrolled out');
  await mobileFilter.fill('消息调试');
  check((await drawer.locator('.links button:visible').count()) === 1, 'mobile navigation filter');
  await mobileFilter.press('ArrowUp');
  check((await drawer.locator('.links button:focus').count()) === 1, 'drawer keyboard navigation');
  await page.keyboard.press('Escape');
  check(await mobileFilter.evaluate(el => !el.value && el === document.activeElement), 'drawer search lost focus');
  await mobileFilter.fill('消息调试');
  await mobileFilter.press('Escape');
  await text('应用管理', drawer).waitFor();
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: '搜索页面' }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '展开侧栏' }).click();
  check(!(await page.locator('main > header').count()), 'duplicate page header');
  await page.getByRole('button', { name: '搜索页面', exact: true }).click();
  const quickSearch = page.getByRole('combobox', { name: '搜索页面' });
  check(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY === 'hidden'), 'search dialog did not lock the page');
  const dialogSurface = () =>
    page.locator('dialog[open]').evaluate(el => {
      const backdrop = getComputedStyle(el, '::backdrop');
      return [backdrop.backgroundColor, backdrop.backdropFilter, getComputedStyle(el).boxShadow, getComputedStyle(document.documentElement).overflowY].join(
        '|'
      );
    });
  const initialSurface = await dialogSurface();
  await quickSearch.fill('离线测试消息');
  await page.getByRole('option').filter({ hasText: '消息调试' }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '账户与安全' }).click();
  await text('刷新当前页面').click();
  check(await page.evaluate(() => getComputedStyle(document.documentElement).overflowY !== 'hidden'), 'scroll lock left after dismissal');
  const notices = page.getByRole('region', { name: '控制台通知' });
  await text('已同步运行状态', notices).waitFor();
  await notices.getByRole('button', { name: '关闭通知' }).click();
  await notices.getByRole('status').waitFor({ state: 'hidden' });
  let failConfig = true;
  for (const action of ['config']) {
    await page.route('**/api/system/' + action, async route => {
      await new Promise(resolve => setTimeout(resolve, 950));
      if (action === 'config' && failConfig) {
        failConfig = false;
        return route.fulfill({ status: 409, json: { message: '测试版本冲突' } });
      }
      return route.continue();
    });
  }
  const locked = async control => {
    await text('正在保存，请稍候…').first().waitFor();
    check(await control.isDisabled(), 'editor still writable during save');
  };
  await navigate('实时日志');
  await text('暂停刷新').waitFor();
  await navigate('指令管理');
  await text('指令规则导入 / 导出').waitFor();
  const requested = await page.evaluate(() => performance.getEntriesByType('resource').map(e => new URL(e.name).pathname));
  check(
    requested.some(path => path.endsWith('/Commands.js')) && requested.some(path => path.endsWith('/Logs.js')),
    'expected lazy diagnostic and command screens'
  );
  check(!requested.some(path => /\/(administration|Updates|RoleGrants)\.(js|css)$/.test(path)), 'unrelated page assets loaded for logs or commands');
  // Test each failed dependency on a cold document, before Vite caches it.
  for (const [file, name] of [['administration.js', '框架配置']]) {
    const path = '**/assets/' + file;
    await page.route(path, route => route.abort());
    await navigate(name);
    await text(name + '加载失败').waitFor();
    await page.unroute(path);
    await text('返回概览').click();
    await page.locator('main h1').filter({ hasText: '运行概览' }).waitFor();
    await navigate(name);
    await text('重新载入控制台').click();
    await page.locator('nav').waitFor();
  }
  await navigate('框架配置');
  check(!(await guard()), 'stale guard after leaving');
  const port = page.getByLabel('管理服务端口', { exact: true });
  await page.setViewportSize({ width: 320, height: 218 });
  await port.focus();
  check(
    await port.evaluate(async field => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const top = document.querySelector('.console-bar').getBoundingClientRect().bottom;
      return field.labels[0].getBoundingClientRect().top >= top && field.getBoundingClientRect().bottom <= innerHeight;
    }),
    'short viewport clipped the focused configuration label'
  );
  await page.setViewportSize({ width: 320, height: 650 });
  await page.getByRole('button', { name: '账户与安全' }).click();
  await text('刷新当前页面').click();
  await text('已同步运行状态', notices).waitFor();
  await port.fill('34123');
  await page.waitForFunction(() => document.activeElement.getBoundingClientRect().bottom <= document.querySelector('.saveBar').getBoundingClientRect().top);
  check(
    await save.evaluate(el => {
      const r = el.getBoundingClientRect(),
        t = document.querySelector('[aria-label="控制台通知"]').getBoundingClientRect();
      return (t.bottom <= r.top || t.top >= r.bottom) && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }),
    'notification blocks save'
  );
  await page.setViewportSize({ width: 1366, height: 840 });
  await text('仅看本次修改 · 1').click();
  await page.getByRole('button', { name: '恢复管理服务端口' }).click();
  check(!(await guard()), 'reset left config dirty');
  check(await text('仅看本次修改 · 0').evaluate(el => el === document.activeElement), 'focus lost after reset');
  await text('仅看本次修改 · 0').click();
  await port.fill('34123');
  await navigate('消息处理');
  await text('保存配置 · 1').waitFor();
  await navigate('事件开关');
  await navigate('框架配置');
  check((await port.inputValue()) === '34123', 'cross-page settings draft lost');
  await port.focus();
  await page.keyboard.press('Control+k');
  check((await dialogSurface()) === initialSurface, 'lazy page styles changed command dialog');
  await quickSearch.press('Escape');
  check(await port.evaluate(el => el === document.activeElement), 'command menu did not restore focus');
  await page.keyboard.press('Control+k');
  const box = page.getByRole('combobox', { name: '搜索页面' });
  const options = page.getByRole('listbox', { name: '控制台页面' }).getByRole('option');
  await box.fill('运行概览');
  await box.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
  await box.fill('没有这个页面abcdef');
  await page.getByText('没有匹配的页面').waitFor();
  await box.fill('');
  await box.press('End');
  check((await options.last().getAttribute('aria-selected')) === 'true', 'command last selection');
  await box.press('Home');
  check((await options.first().getAttribute('aria-selected')) === 'true', 'command first selection');
  await box.fill('运行概览');
  await box.press('Enter');
  await answer('取消');
  check((await port.inputValue()) === '34123', 'command menu lost settings');
  await save.click();
  check((await alert.innerText()).includes('34123'), 'missing config diff');
  await answer('取消');
  await save.click();
  await answer('保存配置');
  await locked(port);
  await text('测试版本冲突').waitFor();
  check((await port.isEnabled()) && (await port.inputValue()) === '34123' && (await guard()), 'conflict lost draft');
  await save.click();
  await answer('保存配置');
  await locked(port);
  await text('保存配置 · 0').waitFor();
  check(!(await guard()), 'guard still active after saving');
  await navigate('运行概览');
  const metric = page.locator('.overview-summary .stats button').first();
  await metric.hover();
  check(await metric.evaluate(el => getComputedStyle(el).backgroundColor !== 'rgb(255, 255, 255)'), 'white hover on white overview text');
  await page.route('**/api/system/metrics', async route => {
    const response = await route.fetch();
    const json = await response.json();
    const row = json.data.samples.at(-1),
      now = Date.now();
    json.data.plugins = Array.from({ length: 12 }, (_, i) => ({ name: '插件' + (i + 1), count: i + 1, avg: i * 1.2, errors: i % 2 }));
    json.data.samples = [0, 5000, 180000].map((delta, i) => ({ ...row, time: now - 180000 + delta, cpu: i + 3 }));
    await route.fulfill({ response, json });
  });
  await navigate('实时日志');
  await text('暂停刷新').click();
  await text('恢复刷新').click();
  await navigate('消息追踪');
  await page.getByLabel('筛选消息').fill('test-bot');
  await navigate('消息调试');
  await page.getByText('脱敏样本', { exact: false }).waitFor();
  await page
    .locator('main')
    .getByText(/仅显示样本|测试处理器 ·/)
    .waitFor();
  if (await text('运行样本').count()) {
    await page.getByLabel('测试消息').fill('测试样本');
    await text('重置样本').click();
    check((await page.getByLabel('测试消息').inputValue()) === '你好', 'sample reset failed');
    await page.getByLabel('测试场景').selectOption('mention');
    await text('运行样本').click();
    await text('@ 你好').waitFor({ timeout: 10000 });
  }
  await navigate('运行概览');
  const resources = page.locator('main h2').filter({ hasText: /^进程资源$/ });
  await page.locator('.trend-tabs button').nth(1).click();
  await page.locator('svg[aria-label^="常驻内存趋势"]').waitFor();
  await text('查看性能').click();
  await text('独立重连').click();
  await alert.waitFor();
  check(await alert.getByRole('button', { name: '取消' }).evaluate(el => el === document.activeElement), 'destructive confirmation did not focus cancel');
  await answer('确认重连');
  await text('a · 连接已恢复').waitFor({ timeout: 10000 });
  await page.getByText(/待收发验证.*心跳已确认/).waitFor();
  check(reconnected, 'reconnect was not sent');
  await text('采样中断 · 1 处').waitFor();
  await text('采样中断 · 1 处').press('Enter');
  await page.locator('main [data-slot="collapsible"][open] p').first().waitFor();
  await text('采样中断 · 1 处').click();
  const table = page.getByRole('table', { name: '插件处理器' });
  await table.getByRole('button', { name: '调用' }).click();
  await table.getByRole('button', { name: '调用' }).click();
  check((await table.locator('tbody td').first().innerText()) === '插件12', 'numeric sort');
  check((await resources.count()) === 1, 'resource card duplicated after lazy load');
  await text('下一页').click();
  await text('2 / 2').waitFor();
  const pluginQuery = page.getByPlaceholder('搜索处理器插件');
  await pluginQuery.fill('插件12');
  await text('插件12', table).waitFor();
  await pluginQuery.fill('');
  await text('1 / 2').waitFor();
  await text('显示列').click();
  const avg = page.getByRole('checkbox', { name: '平均耗时' });
  await avg.uncheck();
  check((await table.locator('thead th').count()) === 3, 'column still visible');
  await avg.check();
  await text('显示列').click();
  await page.setViewportSize({ width: 320, height: 730 });
  await page.getByLabel('插件处理器排序').selectOption('2');
  check((await table.locator('tbody td').first().innerText()) === '插件1', 'mobile sorting');
  await page.setViewportSize({ width: 1366, height: 840 });
  const graph = page.locator('main svg[aria-label*="趋势"]').first();
  check(await graph.locator('polyline').evaluate(el => el.points.length === 2), 'graph bridged missing samples');
  await graph.hover({ position: { x: 5, y: 10 } });
  await page.getByText('预览采样').waitFor();
  await page.mouse.move(0, 0);
  await page.getByText('最新采样').waitFor();
  const slider = page.getByRole('slider', { name: '查看历史采样' });
  await slider.press('Home');
  await text('跟随最新').click();
  check(await text('跟随最新').isDisabled(), 'not following latest');
  await text('5 分钟').click();
  await navigate('运行概览');
  await page
    .getByText(/最近 5 分钟/)
    .first()
    .waitFor();
  await page.locator('.trend-tabs button').nth(1).click();
  await page.locator('svg[aria-label^="常驻内存趋势"]').waitFor();
  await text('查看性能').click();
  await page.getByRole('button', { name: '5 分钟', exact: true, pressed: true }).waitFor();
  await navigate('应用管理');
  await text('配置').first().click();
  await page.locator('h1').filter({ hasText: '插件配置' }).waitFor();
  check(!(await page.locator('dialog[open]').count()) && page.url().includes('#/plugin/'), 'plugin editor not a page');
  await page.reload();
  await text('保存插件配置').waitFor();
  await page.goBack();
  await page.locator('h1').filter({ hasText: '应用管理' }).waitFor();
  await page
    .getByRole('button', { name: /更多操作/ })
    .first()
    .click();
  await page.getByRole('menuitem', { name: '停用' }).click();
  await answer('取消');
  await page.locator('button[aria-label*="更多操作"]:focus').waitFor();
  await navigate('应用市场');
  await text('检查更新').waitFor();
  const marketSearch = page.getByPlaceholder('搜索插件、作者或包名');
  await marketSearch.fill('测试');
  await page.getByLabel('分类').selectOption('功能');
  await page.getByLabel('安装状态').selectOption('updates');
  await page.getByText('尚未检查更新').waitFor();
  await text('检查更新').click();
  await page.getByText('查看版本变化 2.0').waitFor();
  check((await marketSearch.inputValue()) === '测试' && (await page.getByLabel('分类').inputValue()) === '功能', 'lost market filters');
  await page.setViewportSize({ width: 320, height: 740 });
  await text('重置筛选').click();
  check(await marketSearch.evaluate(el => el === document.activeElement && !el.value), 'market reset lost focus');
  check(!(await page.getByLabel('安装状态').inputValue()) && !(await page.getByLabel('分类').inputValue()), 'incomplete reset');
  await page.setViewportSize({ width: 1366, height: 840 });
  await navigate('安装记录');
  await page.getByRole('table', { name: '最近操作' }).getByRole('button', { name: '时间' }).click();
  const historySearch = page.getByPlaceholder('搜索应用、版本或结果');
  await historySearch.fill('没有此安装记录');
  await text('没有匹配的记录').waitFor();
  await historySearch.press('Escape');
  await page.getByRole('table', { name: '最近操作' }).locator('th[aria-sort=ascending]').waitFor();
  await page.getByRole('button', { name: '回退到 0.9', exact: true }).click();
  check((await alert.innerText()).includes('1.0 → 0.9'), 'missing rollback versions');
  await answer('取消');
  await navigate('更新中心');
  await text('批量检查').waitFor();
  await page.getByText(/运行健康 ·/).click();
  await page.getByText(/心跳延迟/).waitFor();
  await navigate('作用范围');
  await text('添加拒绝规则').click();
  await page.getByLabel('用户', { exact: true }).first().fill('visitor');
  await text('保存作用范围').click();
  await answer('确认执行');
  await page.locator('.ops-center > fieldset:enabled').waitFor();
  await page.getByLabel('用户', { exact: true }).last().fill('visitor');
  await text('测试范围').click();
  await page.getByText(/拒绝 · apps/).waitFor();
  await navigate('配置历史');
  await text('立即备份').click();
  await page
    .locator('.ops-center')
    .getByText(/手动备份/)
    .first()
    .waitFor();
  await text('对比当前配置').first().click();
  await text('内容一致').waitFor();
  await navigate('维护与流量');
  await page.getByLabel('群聊每分钟上限').fill('42');
  check(await guard(), 'traffic draft not protected');
  await text('重新读取').click();
  await answer('取消');
  check((await page.getByLabel('群聊每分钟上限').inputValue()) === '42', 'cancelled refresh lost edits');
  await text('保存流量策略').click();
  await answer('确认执行');
  await page.locator('.ops-center > fieldset:enabled').waitFor();
  await navigate('异常告警');
  const cards = page.locator('.ops-center > fieldset > .card');
  await cards.nth(1).waitFor();
  check(await cards.evaluateAll(([a, b]) => Math.abs(b.getBoundingClientRect().top - a.getBoundingClientRect().bottom - 14) < 1), 'alert cards double gap');
  await text('推送设置').click();
  const delivery = page.getByRole('dialog', { name: '告警推送设置' });
  await page.setViewportSize({ width: 320, height: 650 });
  check(await delivery.evaluate(el => el.scrollWidth <= el.clientWidth), 'delivery dialog overflow');
  await text('群聊', delivery).click();
  check((await delivery.locator('.delivery-target [aria-pressed=true]').innerText()) === '群聊', 'delivery selection');
  check(
    await delivery
      .locator('.actions button')
      .evaluateAll(items => items.length === 2 && items.every(item => item.offsetHeight >= 44) && items[0].offsetTop === items[1].offsetTop),
    'delivery action targets'
  );
  await delivery.getByLabel('发送机器人账号').fill('sample');
  await text('应用设置', delivery).click();
  await delivery.getByRole('alert').waitFor();
  check(
    await delivery.getByLabel('目标群号').evaluate(el => el.matches(':focus[aria-invalid=true]') && el.getAttribute('aria-describedby') === 'delivery-error'),
    '目标群号 error focus'
  );
  await delivery.getByLabel('目标群号').fill('123456');
  await delivery.getByLabel('Webhook 地址').fill('invalid');
  await text('应用设置', delivery).click();
  await delivery.getByText(/Webhook 请使用/).waitFor();
  check(
    await delivery
      .getByLabel('Webhook 地址')
      .evaluate(el => el.matches(':focus[aria-invalid=true]') && el.getAttribute('aria-describedby') === 'delivery-error'),
    'Webhook 地址 error focus'
  );
  // Model an overlay keyboard separately from a layout resize. Preserve pinch zoom.
  const keyboardCheck = await delivery.evaluate(async dialog => {
    const viewport = window.visualViewport;
    const resize = async (height, scale) => {
      Object.defineProperties(viewport, {
        height: { configurable: true, value: height },
        scale: { configurable: true, value: scale }
      });
      viewport.dispatchEvent(new Event('resize'));
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    };
    try {
      await resize(319, 1);
      const box = dialog.getBoundingClientRect();
      const input = document.activeElement.getBoundingClientRect();
      const actions = dialog.querySelector('.actions').getBoundingClientRect();
      const visible = box.top >= 0 && box.bottom <= 319 && input.top >= box.top && input.bottom <= actions.top && actions.bottom <= 319;
      await resize(218, 1);
      const compact = dialog.getBoundingClientRect().bottom <= 218 && dialog.scrollHeight > dialog.clientHeight;
      await resize(218, 2);
      return visible && compact && !document.documentElement.hasAttribute('data-keyboard');
    } finally {
      delete viewport.height;
      delete viewport.scale;
      viewport.dispatchEvent(new Event('resize'));
    }
  });
  check(keyboardCheck, 'keyboard geometry, compact mode or pinch zoom regression');
  await delivery.getByLabel('Webhook 地址').fill('');
  check(!(await delivery.getByRole('alert').count()), 'stale validation error');
  await page.keyboard.press('Escape');
  await answer('取消');
  check((await delivery.getByLabel('目标群号').inputValue()) === '123456', 'delivery draft lost');
  await text('应用设置', delivery).click();
  await text('群聊 · 123456').waitFor();
  await page.setViewportSize({ width: 1366, height: 840 });
  await text('保存告警规则').click();
  await answer('取消');
  await text('推送设置').click();
  await delivery.getByLabel('目标群号').fill('');
  await delivery.getByLabel('发送机器人账号').fill('');
  await text('私聊', delivery).click();
  await text('应用设置', delivery).click();
  await page.getByLabel('离线秒数').fill('90');
  await page.getByLabel('观察期异常自动回退兼容版本，否则暂停').check();
  await text('保存告警规则').click();
  await answer('确认执行');
  await page.locator('.ops-center > fieldset:enabled').waitFor();
  await navigate('维护与流量');
  check((await page.getByLabel('群聊每分钟上限').inputValue()) === '42', 'flow settings were not saved');
  let commandWrite;
  const policy = {
    scope: 'channel',
    enabled: true,
    master: true,
    mention: false,
    users: [],
    deniedUsers: ['muted'],
    channels: [],
    deniedChannels: [],
    platforms: [],
    bots: []
  };
  const entry = { matched: true, id: 'test-rule', app: 'sample', trigger: '/help', kind: '文本', alias: '', priority: 1, cooldown: 0, permission: policy };
  const commands = route => (route.request().postDataJSON().page === 'commands' ? route.fulfill({ json: { data: [entry] } }) : route.fallback());
  await page.route('**/api/system/ops-read', commands);
  await navigate('指令管理');
  await text('测试匹配').click();
  await text('指令规则导入 / 导出').click();
  const importRule = obj =>
    page.getByLabel('导入指令规则').evaluate((el, content) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([JSON.stringify(content)], 'rules.json', { type: 'application/json' }));
      el.files = transfer.files;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, obj);
  await importRule({ version: 1, rules: [{ id: 'abc', priority: 20000 }] });
  await page.getByText(/重复或无效的指令规则/).waitFor();
  await importRule({ version: 1, rules: [{ id: 'unknown-cmd', priority: 10, alias: '', cooldown: 0 }] });
  await text('未注册').waitFor();
  await importRule({ version: 1, rules: [{ ...entry, priority: 24, permission: { master: false } }] });
  await text('检查变更').click();
  await page.locator('#rule-editor').waitFor();
  check(await guard(), 'missing command draft protection');
  await page.getByLabel('测试内容').press('Enter');
  await text('已匹配 /help，未执行处理器。').waitFor();
  await page.getByLabel('测试内容').fill('new');
  check(!(await text('已匹配 /help，未执行处理器。').count()), 'old test result not cleared');
  check(!(await page.getByLabel('搜索指令或插件').count()) && page.url().includes('#/rule/'), 'rule must have a dedicated editor');
  await page.getByRole('button', { name: '返回指令转移' }).click();
  await answer('取消');
  await page.locator('#rule-editor').waitFor();
  await page.route(
    '**/api/system/ops-write',
    async route => {
      commandWrite = route.request().postDataJSON();
      const response = await page.request.get(new URL('/api/system/state', page.url()).href, {
        headers: { Authorization: route.request().headers().authorization }
      });
      await route.fulfill({ response });
    },
    { times: 1 }
  );
  await text('保存指令').click();
  await page.locator('#rule-editor').waitFor({ state: 'hidden' });
  check(
    commandWrite?.priority === 24 && commandWrite.permission.master && commandWrite.permission.deniedUsers[0] === 'muted',
    'rule transfer changed permissions'
  );
  await page.unroute('**/api/system/ops-read', commands);
  await navigate('定时任务');
  await page.getByLabel('筛选任务').fill('job');
  let count = 0;
  for (const width of [1366, 961, 960, 768, 375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    if (width === 375) {
      await page.getByRole('button', { name: '账户与安全' }).click();
      const menuActions = page.locator('.account-actions .menu-action');
      check(
        await menuActions.evaluateAll(items => {
          const boxes = items.map(item => item.getBoundingClientRect());
          return (
            boxes.length === 4 &&
            boxes.every((box, i) => box.height >= 44 && box.left === boxes[0].left && (!i || Math.abs(box.top - boxes[i - 1].bottom - 2) < 1))
          );
        }),
        'account action alignment or touch height'
      );
      const before = await page.locator('html').getAttribute('data-theme');
      await page.locator('dialog .theme').click();
      check(before !== (await page.locator('html').getAttribute('data-theme')), 'theme unchanged');
      await page.keyboard.press('Escape');
    }
    for (let i = 0; i < 27; i++) {
      const mobile = await page.locator('nav .menu').isVisible();
      if (mobile) await page.locator('nav .menu').click();
      const link = page.locator((mobile ? 'dialog' : 'nav') + ' .links button').nth(i);
      const name = await link.getAttribute('aria-label');
      if (!mobile && !(await link.isVisible())) await page.getByLabel('筛选导航').fill(name);
      await link.click();
      await page.locator('main h1').filter({ hasText: name }).waitFor();
      await text('正在加载页面…').waitFor({ state: 'hidden' });
      await page.waitForTimeout(100);
      if (name === '性能监控') await resources.first().waitFor();
      check((await resources.count()) === (name === '性能监控' ? 1 : 0), name + ' resource card count at ' + width);
      check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' overflows at ' + width);
      count++;
    }
  }
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.reload();
  await page.locator('nav').waitFor();
  const reopened = await page.context().newPage();
  reopened.setDefaultTimeout(5000);
  await reopened.goto(page.url());
  await reopened.getByRole('button', { name: '账户与安全' }).click();
  await text('退出管理', reopened).click();
  await reopened.locator('#credential').waitFor();
  await page.locator('#credential').waitFor();
  await reopened.close();
  await page.reload();
  await page.locator('#credential').waitFor();
  check(!errors.length, errors.join(', '));
  return 'passed system settings, save conflicts, keyboard navigation, monitoring, market, application controls and ' + count + ' layout checks';
}

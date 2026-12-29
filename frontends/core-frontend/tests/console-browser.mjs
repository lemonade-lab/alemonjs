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
  const navigate = async name => text(name, page.locator('nav .links')).click();
  const alert = page.getByRole('alertdialog');
  const answer = async name => {
    await text(name, alert).click();
    await alert.waitFor({ state: 'hidden' });
  };
  const group = page.getByRole('group', { name: '触发器类型' });
  const title = page.getByLabel('任务名称');
  const save = page.getByRole('button', { name: '保存配置 · 1' });
  const guard = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.locator('#credential').fill(secret);
  await text('登录').click();
  await page.locator('nav').waitFor();
  const app = { id: 'test', name: '测试应用', installMode: 'npm', subtype: '功能', description: '测试说明', ownerLogin: '作者', packageName: 'test' };
  await page.route('**/api/console/catalog', route => route.fulfill({ json: { data: [app] } }));
  await page.route('**/api/console/package-status', route =>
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
  await page.route('**/api/console/details', route => route.fulfill({ json: { data: { item: app, versions: ['2.0', '1.0'], markdown: '', warning: '' } } }));
  let failRefresh = true;
  await page.route('**/api/console/social', route => {
    const { op, uploads, bot, refresh } = route.request().postDataJSON();
    if (op === 'mediaInfo') {
      if (refresh && failRefresh) {
        failRefresh = false;
        return route.fulfill({ status: 503, json: { message: '模拟额度查询失败' } });
      }
      const accounts = [
        { key: 'small', id: '101' },
        { key: 'full', id: '102' }
      ];
      check(uploads === 1, 'only local Markdown images should count');
      const used = bot === 'full' ? 100 : 22;
      return route.fulfill({
        json: { data: { accounts, ...(bot && { bot, estimated: { uploads, quotaCost: uploads }, quota: { limit: 100, used, remaining: 100 - used } }) } }
      });
    }
    const data = {
      bots: [
        {
          key: 'bot',
          BotId: '101',
          Platform: 'fixture',
          state: 'ready',
          seen: Date.now(),
          features: [
            'groups',
            'members',
            'friends',
            'requests',
            'card',
            'mute',
            'admin',
            'kick',
            'leave',
            'rename',
            'deleteFriend',
            'sendUser',
            'sendGroup',
            'decide'
          ]
        }
      ],
      groups: [{ id: 'g1', name: '测试群', note: '1' }],
      members: [{ id: 'u1', name: '测试成员', note: '' }]
    };
    if (['friends', 'groups', 'requests'].includes(op)) {
      data[op] = [...(data[op] || []), ...Array.from({ length: 35 }, (_, i) => ({ name: '对象' + i, id: String(i + 100), note: '1' }))];
    }
    return route.fulfill({ json: { data: data[op] || [] } });
  });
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
  const fullWidth = (await sidebar.boundingBox()).width;
  await page.getByRole('button', { name: '收起侧栏' }).press('Enter');
  check((await sidebar.boundingBox()).width < fullWidth, 'sidebar did not collapse');
  await sidebar.getByRole('button', { name: '运行概览' }).click();
  await page.setViewportSize({ width: 375, height: 812 });
  await sidebar.locator('.menu').click();
  const drawer = page.getByRole('dialog', { name: '导航' });
  await text('应用管理', drawer).waitFor();
  await drawer.locator('[aria-current="page"]:focus').waitFor();
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.getByRole('button', { name: '展开侧栏' }).click();
  await page.locator('main .theme button').hover();
  await page.getByRole('tooltip').waitFor();
  await text('刷新', page.locator('main > header')).click();
  const notices = page.getByRole('region', { name: '控制台通知' });
  await text('已同步运行状态', notices).waitFor();
  await notices.getByRole('button', { name: '关闭通知' }).click();
  await notices.getByRole('status').waitFor({ state: 'hidden' });
  let failConfig = true;
  for (const action of ['config', 'event-reply', 'workflows']) {
    await page.route('**/api/console/' + action, async route => {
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
  // Test each failed dependency on a cold document, before Vite caches it.
  for (const [file, name] of [
    ['Workflows.js', '自动化工作流'],
    ['BlockList.css', '事件响应']
  ]) {
    const path = '**/assets/' + file;
    await page.route(path, route => route.abort());
    await navigate(name);
    await text(name + '加载失败').waitFor();
    await page.unroute(path);
    await text('返回概览').click();
    await page.locator('main h1').filter({ hasText: '运行概览' }).waitFor();
    await navigate(name);
    await text('重新载入控制台').click();
    await page.locator('#credential').fill(secret);
    await text('登录').click();
    await page.locator('nav').waitFor();
  }
  await navigate('自动化工作流');
  await page.locator('.wfBody').waitFor();
  check(await page.locator('.wfBody').evaluate(el => getComputedStyle(el).display === 'grid'), 'workflow stylesheet missing');
  check((await group.getByRole('button').count()) === 2 && (await text('Webhook', group).isVisible()), 'only webhook and timer should be offered');
  await text('定时触发', group).click();
  check(!(await page.getByLabel('发送内容').inputValue()).includes('payload.'), 'timer retained webhook example');
  const days = page.getByRole('group', { name: '执行日期' });
  await page.setViewportSize({ width: 320, height: 730 });
  const targetId = page.locator('.wfStart').getByRole('textbox', { name: '目标 ID' });
  await targetId.focus();
  await targetId.press('Tab');
  await text('请填写目标 ID').waitFor();
  check(
    await targetId.evaluate(el => el.getAttribute('aria-invalid') === 'true' && !!document.getElementById(el.getAttribute('aria-describedby'))),
    'invalid field not described'
  );
  await targetId.fill('123');
  check(!(await targetId.getAttribute('aria-invalid')), 'valid field still invalid');
  await targetId.fill('');
  await text('周一', days).press('End');
  check(await text('周日', days).evaluate(el => el === document.activeElement), 'weekday focus');
  check((await days.locator('[aria-pressed=true]').count()) === 7, 'arrow toggled a weekday');
  await page.keyboard.press('Space');
  await text('每周 6 天').waitFor();
  check(await days.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth), 'weekday layout overflow');
  await page.keyboard.press('Space');
  await text('每天').waitFor();
  await page.setViewportSize({ width: 1366, height: 840 });
  await text('Webhook', group).click();
  await text('定时触发', group).click();
  await text('Webhook', group).click();
  check(!(await guard()), 'switch alone marked dirty');
  await text('定时触发', group).click();
  await targetId.fill('13579');
  await text('Webhook', group).click();
  check(await guard(), 'hidden draft unguarded');
  await navigate('运行概览');
  await answer('取消');
  await text('保存任务').click();
  await text('只保存当前触发器？').waitFor();
  await answer('取消');
  await text('定时触发', group).click();
  check((await targetId.inputValue()) === '13579', 'hidden draft lost');
  await targetId.fill('');
  await text('Webhook', group).click();
  check(!(await guard()), 'restored trigger left dirty');
  await title.fill('保留我的草稿');
  await page.locator('.wfStart').getByRole('textbox', { name: '机器人 ID' }).fill('bot-1');
  await targetId.fill('20001');
  await text('Webhook', group).press('ArrowRight');
  await text('定时触发', group).press('ArrowLeft');
  check((await targetId.inputValue()) === '20001', 'trigger draft lost');
  check(await guard(), 'page reload unguarded');
  await navigate('运行概览');
  await answer('取消');
  check((await title.inputValue()) === '保留我的草稿', 'sidebar discarded task');
  await text('刷新', page.locator('main > header')).click();
  await answer('取消');
  check((await targetId.inputValue()) === '20001', 'refresh discarded task');
  await text('＋ 定时任务').click();
  await answer('取消');
  await text('保存任务').click();
  await locked(title);
  check(await text('＋ 定时任务').isDisabled(), 'task switching during save');
  await text('正在保存，请稍候…').waitFor({ state: 'hidden' });
  check((await title.inputValue()) === '保留我的草稿' && !(await guard()), 'workflow save failed');
  const taskSearch = page.getByPlaceholder('搜索任务、触发方式或时间');
  await taskSearch.fill('不存在的任务');
  await text('没有匹配的任务').waitFor();
  await taskSearch.fill('Webhook');
  await text('匹配 1 个任务').waitFor();
  check(!(await guard()), 'task filter changed draft');
  await page
    .getByRole('button', { name: /编辑图文/ })
    .first()
    .click();
  const flowEditor = page.getByRole('dialog', { name: '工作流 · 图文消息' });
  const canvas = page.getByRole('dialog', { name: '气泡设计器' });
  const addButton = async (label = '查看帮助', command = '/帮助', target) => {
    const button = canvas.getByRole('button', { name: '拖入按钮', exact: true });
    if (target) await button.dragTo(target);
    else await button.click();
    await canvas.getByLabel('按钮文字').fill(label);
    await canvas.getByLabel('执行指令').fill(command);
  };
  await text('编辑气泡', flowEditor).click();
  await canvas.getByRole('button', { name: '添加按钮组' }).click();
  await addButton();
  await text('应用气泡', canvas).click();
  await text('应用图文', flowEditor).click();
  await page
    .getByText(/按钮组.*帮助/)
    .first()
    .waitFor();
  await title.fill('另一个草稿');
  await navigate('框架配置');
  await answer('放弃修改');
  check(!(await guard()), 'stale guard after leaving');
  const port = page.getByLabel('管理服务端口', { exact: true });
  await page.setViewportSize({ width: 320, height: 650 });
  await text('刷新', page.locator('main > header')).click();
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
  await page.keyboard.press('Control+k');
  const box = page.getByRole('combobox', { name: '搜索页面' });
  const options = page.getByRole('listbox', { name: '控制台页面' }).getByRole('option');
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
  await navigate('事件响应');
  await page.getByRole('searchbox').fill('member.add');
  await text('编辑').click();
  const editor = page.getByRole('dialog', { name: '群成员加入' });
  await editor.getByRole('switch').click();
  await text('继续传递', editor).press('ArrowRight');
  await text('新增气泡', editor).click();
  const initialPieces = canvas.locator('.canvas-piece');
  check((await initialPieces.count()) === 1 && (await initialPieces.first().innerText()) === 'hello word', 'new bubble default text');
  const blocks = canvas.locator('.message-block');
  await canvas.locator('.canvas-piece').first().dblclick();
  const inline = canvas.getByLabel('画布文字');
  await inline.fill('字');
  const unit = await inline.evaluate(el => el.parentElement.offsetWidth);
  await inline.fill('长文字随内容扩展，直到换行。'.repeat(9));
  check(
    await inline.evaluate(
      (el, w) =>
        el.parentElement.offsetWidth > w &&
        el.parentElement.offsetHeight > el.parentElement.parentElement.clientWidth / 12 &&
        el.scrollHeight <= el.clientHeight + 1,
      unit
    ),
    'dynamic text grid sizing'
  );
  await inline.fill('第一段');
  await canvas.getByLabel('画布文字').press('Control+Enter');
  check((await blocks.first().locator('textarea').inputValue()) === '第一段', 'inline text lost');
  await canvas.getByLabel('放大画布').click();
  await text('120%', canvas).click();
  await text('复制', blocks.first()).click();
  await blocks.first().locator('textarea').fill('第二段');
  await blocks.first().getByRole('button', { name: '上移消息' }).press('Enter');
  check((await blocks.first().locator('textarea').inputValue()) === '第二段', 'message order');
  check((await canvas.locator('.canvas-piece').first().innerText()) === '第二段', 'wrong canvas order');
  const pieces = canvas.locator('.canvas-piece');
  const removal = canvas.locator('.canvas-feedback');
  check((await canvas.locator('.canvas-bubble button').count()) === 2, 'unexpected insertion controls');
  await pieces.nth(1).dragTo(removal);
  check((await pieces.count()) === 1 && (await pieces.first().innerText()) === '第二段', 'drag removal of unselected piece failed');
  await text('撤销', canvas).click();
  check((await pieces.count()) === 2, 'removed piece was not restored');
  await text('重做', canvas).click();
  check((await pieces.count()) === 1, 'remove redo failed');
  await page.setViewportSize({ width: 375, height: 812 });
  await canvas.locator('textarea').first().fill('欢迎加入');
  const insertName = canvas.getByRole('button', { name: '插入变量 user.name', exact: true });
  await insertName.click();
  await canvas.getByRole('button', { name: '选中变量 user.name' }).click();
  check(
    await canvas
      .locator('textarea')
      .first()
      .evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd) === '{{user.name}}'),
    'variable token selection'
  );
  await insertName.click();
  check((await canvas.locator('textarea').first().inputValue()) === '欢迎加入{{user.name}}', 'variable replacement');
  await text('查看预览', canvas).click();
  await text('返回编辑', canvas).click();
  await canvas.locator('.canvas-piece').first().waitFor();
  check(await canvas.evaluate(el => el.scrollWidth <= el.clientWidth), 'mobile canvas width');
  await page.setViewportSize({ width: 1366, height: 840 });
  await page.keyboard.press('Escape');
  await answer('取消');
  await canvas.getByRole('button', { name: '添加Markdown', exact: true }).click();
  const allTools = canvas.getByRole('button', { name: '全部积木', exact: true });
  const mdTool = name => canvas.getByRole('button', { name: '添加 Markdown ' + name, exact: true });
  const md = canvas.locator('[data-kind=markdown]');
  check((await allTools.isVisible()) && !(await canvas.getByLabel('添加按钮组').count()), 'parent tools visible in Markdown');
  await page.setViewportSize({ width: 320, height: 760 });
  check(await canvas.evaluate(el => el.scrollWidth <= el.clientWidth), 'mobile markdown palette overflow');
  await mdTool('原文').click();
  await page.setViewportSize({ width: 1366, height: 840 });
  const markdown = canvas.getByLabel('Markdown 源文');
  await markdown.fill('你好！');
  await markdown.press('ArrowLeft');
  await insertName.click();
  await insertName.click();
  check((await markdown.inputValue()) === '你好{{user.name}}{{user.name}}！', 'Markdown caret insertion');
  await mdTool('文字').click();
  await canvas.getByLabel('文字内容').fill('欢迎@');
  await canvas.getByRole('button', { name: '@发送者', exact: true }).click();
  check((await md.locator('[data-md=sender]').count()) === 1, 'inline mention failed');
  await mdTool('加粗').dragTo(md.locator('[data-child]').first(), { targetPosition: { x: 2, y: 5 } });
  await canvas.getByLabel('加粗内容').fill('欢迎');
  check((await md.locator('[data-child]').first().getAttribute('data-md')) === 'bold', 'Markdown drag failed');
  await md.locator('[data-md=bold]').dragTo(removal);
  check(!(await md.locator('[data-md=bold]').count()), 'Markdown drag removal failed');
  await text('撤销', canvas).click();
  await text('查看预览', canvas).click();
  check((await canvas.locator('.format-markdown b').innerText()) === '欢迎', 'markdown preview');
  await text('返回编辑', canvas).click();
  await canvas.locator('.canvas-bubble').click({ position: { x: 10, y: 450 } });
  check(!(await allTools.count()), 'blank grid did not reset palette');
  await md.locator('.nest-header').click();
  await text('移除', blocks).click();
  await canvas.getByLabel('文字样式').selectOption('bold');
  await canvas.getByRole('button', { name: '添加按钮组' }).dragTo(pieces.first(), { targetPosition: { x: 2, y: 6 } });
  const groups = canvas.locator('[data-container]');
  const children = groups.locator('[data-child]');
  check((await children.count()) === 0 && (await text('应用气泡', canvas).isDisabled()), 'empty group must be a draft');
  await addButton('帮助', '/帮助', groups.first());
  await addButton('签到', '/签到');
  check((await children.count()) === 2 && (await pieces.count()) === 2, 'children should not occupy top-level cells');
  await children.last().dragTo(children.first(), { targetPosition: { x: 3, y: 6 } });
  check((await children.first().innerText()) === '签到', 'button reorder failed');
  await allTools.click();
  await canvas.getByRole('button', { name: '添加按钮组', exact: true }).click();
  await children.first().dragTo(groups.last());
  check(
    (await groups.last().getByText('签到', { exact: true }).count()) === 1 && (await groups.first().locator('[data-child]').count()) === 1,
    'move between groups failed'
  );
  await groups.last().locator('[data-child]').dragTo(removal);
  check((await children.count()) === 1 && (await groups.count()) === 2, 'drag erased parent');
  await text('撤销', canvas).click();
  check((await children.count()) === 2, 'restore nested button');
  await groups
    .last()
    .getByRole('button', { name: /块 按钮组/ })
    .click();
  await text('移除', blocks).click();
  if (await allTools.count()) await allTools.click();
  await canvas.getByRole('button', { name: '添加下拉选择', exact: true }).click();
  await canvas.getByLabel('交互标识').fill('region');
  await children.first().dragTo(groups.last());
  check(
    (await groups.first().locator('[data-child]').count()) === 1 && (await groups.last().locator('[data-child]').count()) === 0,
    'incompatible container accepted a button'
  );
  await canvas.getByLabel('拖入选项').dragTo(groups.last());
  await canvas.getByLabel('选项文字').fill('广州');
  await canvas.getByLabel('选项值').fill('gz');
  await groups
    .last()
    .getByRole('button', { name: /块 下拉选择/ })
    .click();
  await text('移除', blocks).click();
  const newRow = canvas.getByLabel('新增按钮行');
  const rows = groups.first().locator('[data-row]');
  await newRow.click();
  check((await rows.count()) === 2 && (await children.count()) === 1 && (await text('应用气泡', canvas).isDisabled()), 'row plus must add only an empty row');
  await addButton('群规', '/群规', rows.last());
  await children.first().dragTo(rows.last(), { targetPosition: { x: 4, y: 12 } });
  check((await rows.last().locator('[data-child]').count()) === 2, 'button move into second row failed');
  await text('撤销', canvas).click();
  for (let j = 0; j < 3; j++) await newRow.click();
  check((await rows.count()) === 5 && (await newRow.isDisabled()), 'button row limit failed');
  for (let j = 5; j > 2; j--) await canvas.getByLabel('移除第 ' + j + ' 行').click();
  await text('查看预览', canvas).click();
  check((await canvas.locator('.format-buttons').count()) === 2, 'preview merged rows');
  await canvas.getByLabel('预览平台').selectOption('qq-bot');
  await text('根据会话能力自动匹配按钮组', canvas).waitFor();
  await canvas.getByLabel('预览平台').selectOption('qq-text');
  await text('按钮将转为文字', canvas).waitFor();
  check(!(await canvas.locator('.format-buttons').count()) && (await canvas.innerText()).includes('[群规]'), 'plain preview lost labels');
  await text('返回编辑', canvas).click();
  await canvas.getByLabel('第 1 块 按钮组').dragTo(pieces.last(), { targetPosition: { x: (await pieces.last().boundingBox()).width - 3, y: 6 } });
  await canvas.getByLabel('第 2 块 按钮组').waitFor();
  await text('撤销', canvas).click();
  await canvas.getByLabel('第 1 块 按钮组').waitFor();
  await text('重做', canvas).click();
  await canvas.getByLabel('第 2 块 按钮组').waitFor();
  check(await pieces.last().evaluate(el => el.offsetWidth >= el.parentElement.clientWidth - 5), 'buttons must span a row');
  await allTools.click();
  await canvas.getByRole('button', { name: '添加图片', exact: true }).click();
  await text('自行设计', canvas).click();
  await text('取消', page.getByRole('dialog', { name: '图片设计器' })).click();
  await canvas.getByPlaceholder('https://…').waitFor();
  await canvas.getByRole('button', { name: '添加视频', exact: true }).click();
  await canvas.getByLabel('视频地址').fill('https://example.org/video.mp4');
  check(
    await pieces.last().evaluate(el => el.offsetWidth >= el.parentElement.clientWidth - 5 && el.offsetTop > el.previousElementSibling.offsetTop),
    'video must span a row'
  );
  await text('移除', blocks).click();
  await text('移除', blocks).click();
  check((await pieces.count()) === 2, 'image cancellation changed other blocks');
  await text('应用气泡', canvas).click();
  await text('新增气泡', editor).click();
  await canvas.getByLabel('回复文字').fill('下一条消息');
  await canvas.getByRole('button', { name: '添加图片', exact: true }).click();
  await canvas.getByPlaceholder('https://…').fill(new URL('./assets/lemon.svg', page.url()).href);
  await text('应用气泡', canvas).click();
  const items = editor.locator('.bubble-list li');
  await items.last().getByLabel('上移气泡').click();
  check((await items.first().innerText()).includes('下一条消息'), 'bubble move failed');
  await text('保存响应', editor).click();
  await locked(text('编辑气泡', editor).first());
  await page.keyboard.press('Escape');
  check(await editor.isVisible(), 'closed during save');
  await text('已启用 · 阻止传递').waitFor();
  await page
    .getByText(/欢迎加入.*按钮组/)
    .first()
    .waitFor();
  await text('编辑').click();
  check((await items.count()) === 2 && (await items.first().innerText()).includes('下一条消息'), 'bubble order did not persist');
  await text('编辑气泡', items.first()).click();
  await pieces.last().click();
  check((await canvas.getByPlaceholder('https://…').inputValue()).endsWith('/assets/lemon.svg'), 'URL image lost');
  await text('取消', canvas).click();
  await text('编辑气泡', items.last()).click();
  check((await pieces.count()) === 2, 'designer opened multiple bubbles');
  await canvas.getByLabel('第 2 块 按钮组').click();
  await canvas.getByLabel('新增按钮行').waitFor();
  check((await text('添加按钮', canvas).count()) === 0, 'unexpected inspector add button');
  check((await groups.first().locator('[data-row]').count()) === 2, 'lost second button row');
  check((await groups.first().locator('[data-row]').last().innerText()) === '群规', 'row order lost');
  await children.first().click();
  check((await canvas.getByLabel('执行指令').inputValue()) === '/帮助', 'nested command changed');
  await canvas.locator('.canvas-piece').first().click();
  check((await canvas.getByLabel('文字样式').inputValue()) === 'bold', 'event style lost');
  await page.keyboard.press('Escape');
  await canvas.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  await page.getByRole('switch', { name: '仅已启用' }).click();
  await text('重置筛选').click();
  check(!(await page.getByRole('searchbox').inputValue()), 'event filter did not reset');
  await navigate('运行概览');
  await text('已启用自定义指令').click();
  check((await page.getByLabel('自定义指令状态').inputValue()) === 'enabled', 'overview filter lost');
  await navigate('运行概览');
  await page.route('**/api/console/metrics', async route => {
    const response = await route.fetch();
    const json = await response.json();
    const row = json.data.samples.at(-1),
      now = Date.now();
    json.data.plugins = Array.from({ length: 12 }, (_, i) => ({ name: '插件' + (i + 1), count: i + 1, avg: i * 1.2, errors: i % 2 }));
    json.data.samples = [0, 5000, 180000].map((delta, i) => ({ ...row, time: now - 180000 + delta, cpu: i + 3 }));
    await route.fulfill({ response, json });
  });
  const resources = page.locator('main h2').filter({ hasText: /^进程资源$/ });
  await page.route(
    '**/assets/PluginTable.js',
    async route => {
      await new Promise(resolve => setTimeout(resolve, 400));
      await route.continue();
    },
    { times: 1 }
  );
  await text('查看性能').click();
  await text('正在加载处理器列表…').waitFor();
  check((await resources.count()) === 1, 'resource card duplicated during lazy load');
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
  await text('查看性能').click();
  await page.getByRole('button', { name: '5 分钟', exact: true, pressed: true }).waitFor();
  await navigate('应用管理');
  await page
    .getByRole('button', { name: /更多操作/ })
    .first()
    .click();
  await page.getByRole('menuitem', { name: '停用' }).click();
  await answer('取消');
  await page.locator('button[aria-label*="更多操作"]:focus').waitFor();
  await navigate('群聊管理');
  const search = page.getByPlaceholder('搜索名称或 ID');
  await text('测试群').waitFor();
  await search.fill('找不到的群');
  await text('没有匹配记录，请调整搜索条件').waitFor();
  await page.getByRole('button', { name: '清空搜索' }).click();
  check(await search.evaluate(el => !el.value && el === document.activeElement), 'clear did not return to search');
  await search.fill('不存在');
  await search.press('Escape');
  check(!(await search.inputValue()), 'Escape did not clear search');
  await search.fill('测试');
  const sendDemo = async (title, op) => {
    await text(title).first().click();
    const modal = page.getByRole('dialog', { name: title, exact: true });
    await text('新增气泡', modal).click();
    const body = canvas.getByRole('textbox', { name: '回复文字' });
    await body.fill('你好');
    await canvas.getByLabel('文字样式').selectOption('italic');
    const mention = canvas.getByRole('button', { name: '添加@指定用户' });
    if (op === 'sendGroup') {
      await mention.click();
      await canvas.getByLabel('上移消息').click();
      await canvas.getByRole('textbox', { name: '用户 ID' }).fill('10002');
    } else check((await mention.count()) === 0, 'private mention available');
    await canvas.getByRole('button', { name: '添加Markdown', exact: true }).click();
    check(!(await mdTool('@发送者').count()) && !(await mdTool('@所有人').count()), 'sender or everyone available on proactive send');
    if (op === 'sendGroup') {
      await mdTool('@指定用户').click();
      await canvas.getByPlaceholder('搜索群成员或 ID').fill('测试');
      await text('测试成员', canvas).click();
      check((await canvas.getByRole('textbox', { name: '用户 ID' }).inputValue()) === 'u1', 'member ID not applied');
    } else {
      check(!(await mdTool('@指定用户').count()) && !(await mdTool('@所有人').count()), 'private markdown mention');
      await mdTool('文字').click();
      await canvas.getByLabel('文字内容').fill('私信内容');
    }
    await allTools.click();
    await canvas.getByRole('button', { name: '添加链接' }).click();
    await canvas.getByRole('textbox', { name: '链接文字' }).fill('查看说明');
    await canvas.getByRole('textbox', { name: '链接地址' }).fill('https://example.org/docs');
    await canvas.getByRole('button', { name: '添加按钮组' }).click();
    await addButton();
    await page.setViewportSize({ width: 320, height: 760 });
    check(await canvas.evaluate(el => el.scrollWidth <= el.clientWidth), 'canvas overflow');
    await text('应用气泡', canvas).click();
    check(await modal.evaluate(el => el.scrollWidth <= el.clientWidth), 'sender overflow');
    const sent = page.waitForRequest(r => r.url().endsWith('/api/console/social') && r.postDataJSON().op === op);
    await text('确认' + title, modal).click();
    const outgoing = (await sent).postDataJSON();
    check(outgoing.blocks.at(-1).items?.[0]?.value === '/帮助', 'button not nested in outgoing action');
    check(
      outgoing.confirm && outgoing.blocks.map(x => x.type).join(',') === (op === 'sendGroup' ? 'mention,' : '') + 'text,markdown,link,buttons',
      'lost Format order ' + op + ' ' + outgoing.blocks.map(x => x.type).join(',')
    );
    await modal.waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1366, height: 840 });
  };
  await sendDemo('发送群消息', 'sendGroup');
  await text('成员').click();
  const members = page.getByRole('dialog', { name: '测试群 · 群成员' });
  await text('测试成员', members).waitFor();
  const actions = members.getByRole('button', { name: '测试成员 更多操作' });
  await actions.press('ArrowUp');
  const menu = members.getByRole('menu');
  await menu.waitFor();
  check(
    await menu.evaluate(el => {
      const { left, top, right, bottom } = el.getBoundingClientRect();
      return left >= 0 && top >= 0 && right <= innerWidth && bottom <= innerHeight;
    }),
    'menu outside viewport'
  );
  const focusedItem = () => menu.locator('[role="menuitem"]:focus').innerText();
  check((await focusedItem()) === '移出群聊', 'menu did not open at last action');
  await page.keyboard.press('ArrowDown');
  check((await focusedItem()) === '禁言', 'menu keyboard wrapping failed');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  check((await members.isVisible()) && (await actions.evaluate(el => el === document.activeElement)), 'Escape closed parent sheet or lost focus');
  for (const key of ['Tab', 'Shift+Tab']) {
    await actions.click();
    await page.keyboard.press(key);
    await menu.waitFor({ state: 'hidden' });
    check(await members.evaluate(el => el.contains(document.activeElement)), 'lost focus on ' + key);
  }
  await actions.click();
  await text('测试成员', members).click();
  await menu.waitFor({ state: 'hidden' });
  await actions.click();
  await members.getByRole('menuitem', { name: '禁言', exact: true }).click();
  const mute = page.getByRole('dialog', { name: '禁言', exact: true });
  await mute.waitFor();
  await page.keyboard.press('Escape');
  await mute.waitFor({ state: 'hidden' });
  await members.locator('button[aria-label*="更多操作"]:focus').waitFor();
  await page.keyboard.press('Escape');
  await members.waitFor({ state: 'hidden' });
  check((await search.inputValue()) === '测试', 'lost group filter');
  for (const name of ['群聊管理', '好友管理', '申请管理']) {
    if (name !== '群聊管理') await navigate(name);
    await search.fill('对象12');
    await text('对象12').waitFor();
    const response = page.waitForResponse(r => r.url().endsWith('/api/console/social'));
    await text('刷新列表').click();
    await response;
    await text('正在与适配器通信…').waitFor({ state: 'hidden' });
    check((await search.inputValue()) === '对象12', 'refresh cleared ' + name);
  }
  await page.getByRole('button', { name: /同意 · 对象12/ }).click();
  await page.getByRole('dialog', { name: '同意 · 对象12' }).waitFor();
  await page.keyboard.press('Escape');
  await navigate('好友管理');
  await text('对象12').waitFor();
  check((await search.inputValue()) === '对象12', 'lost query after navigation');
  await sendDemo('发送私信', 'sendUser');
  await search.fill(' 对象12 ');
  await text('对象12').waitFor();
  await search.fill('');
  await text('下一页').click();
  await navigate('群聊管理');
  await text('对象12').waitFor();
  await navigate('好友管理');
  await text('2 / 2').waitFor();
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
  await page.route('**/api/console/state', async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.data.commands = Array.from({ length: 17 }, (_, i) => ({ id: 'test-' + i, app: 'demo', trigger: '/demo' + i, kind: '精确' }));
    json.data.assets = ['a', 'b'].map(x => x.repeat(64) + '.png');
    await route.fulfill({ response, json });
  });
  const assetPath = '**/api/console/assets/*';
  await page.route(assetPath, r => r.fulfill({ status: 404, body: '' }));
  await text('刷新', page.locator('main > header')).click();
  await text('已同步运行状态', notices).waitFor();
  await navigate('素材库');
  await page
    .getByRole('button', { name: /查看素材/ })
    .first()
    .click();
  const picture = page.getByRole('dialog', { name: '素材预览' });
  await text('重试加载', picture).waitFor();
  await page.unroute(assetPath);
  await page.route(assetPath, r =>
    r.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>' })
  );
  await text('重试加载', picture).click();
  await picture.getByRole('img').waitFor();
  await picture.locator('img').evaluate(img => img.decode());
  await text('下一张', picture).click();
  await text('2 / 2', picture).waitFor();
  check(await picture.evaluate(el => el.contains(document.activeElement)), 'gallery lost focus');
  await page.keyboard.press('ArrowLeft');
  await text('1 / 2', picture).waitFor();
  await page.keyboard.press('Escape');
  check(!(await text('指令中心').count()) && !(await text('帮助菜单').count()), 'stale navigation');
  await navigate('应用指令');
  check(!(await text('＋ 新增指令').count()), 'custom controls in application commands');
  await text('下一页').click();
  await text('/demo16').waitFor();
  check(await text('应用指令 · 17').evaluate(el => el === document.activeElement), 'command page focus lost');
  await page.getByPlaceholder('搜索指令、描述或应用').fill('/demo0');
  await text('/demo0').waitFor();
  await navigate('自定义指令');
  check(!(await text('/demo0').count()), 'application commands in custom commands');
  await text('＋ 新增指令').click();
  const newCommand = page.getByRole('dialog', { name: '新增指令' });
  await page.setViewportSize({ width: 320, height: 812 });
  await text('新增气泡', newCommand).click();
  await canvas.getByLabel('气泡画布').waitFor();
  await text('取消', canvas).click();
  check((await newCommand.locator('.bubble-list li').count()) === 0, 'cancel persisted bubble');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1366, height: 840 });
  await text('＋ 新增指令').click();
  await text('新增气泡', newCommand).click();
  {
    await page.setViewportSize({ width: 375, height: 812 });
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    const point = async (el, offset = 0.5) => {
      const r = await el.boundingBox();
      return { x: r.x + r.width * offset, y: r.y + r.height / 2 };
    };
    const gesture = async (target, dest, cancel = false) => {
      const start = await point(target);
      const send = (type, pt) => session.send('Input.dispatchTouchEvent', { type, touchPoints: pt ? [pt] : [] });
      await send('touchStart', start);
      if (dest) {
        for (let i = 1; i <= 5; i++) await send('touchMove', { x: start.x + ((dest.x - start.x) * i) / 5, y: start.y + ((dest.y - start.y) * i) / 5 });
      }
      await send(cancel ? 'touchCancel' : 'touchEnd');
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))));
    };
    const toolText = canvas.getByRole('button', { name: '添加文字', exact: true });
    // Wait for the mobile panel to settle before sending viewport coordinates.
    await toolText.click({ trial: true });
    await gesture(toolText);
    check((await pieces.count()) === 2 && (await pieces.last().getAttribute('data-kind')) === 'text', 'touch tap add');
    await canvas.getByLabel('回复文字').fill('触屏乙');
    await gesture(pieces.last(), await point(pieces.first(), 0.1), true);
    check((await pieces.first().innerText()) === 'hello word', 'touch cancel reordered');
    await gesture(pieces.last(), await point(pieces.first(), 0.1));
    check((await pieces.first().innerText()) === '触屏乙', 'touch reorder');
    await gesture(pieces.last(), await point(removal));
    check((await pieces.count()) === 1 && (await pieces.first().innerText()) === '触屏乙', 'touch removed wrong block');
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await session.detach();
    await text('取消', canvas).click();
    await answer('放弃修改');
    await page.setViewportSize({ width: 1366, height: 840 });
    await text('新增气泡', newCommand).click();
  }
  {
    const problems = [];
    const expectState = (ok, label) => {
      if (!ok) problems.push(label);
    };
    const tool = name => canvas.getByRole('button', { name: '添加' + name, exact: true });
    const undo = () => text('撤销', canvas).click();
    const redo = () => text('重做', canvas).click();
    const active = canvas.locator('[data-child][aria-pressed=true]');
    const panel = () => canvas.locator('.workspace').getAttribute('data-panel');
    const field = canvas.getByLabel('文字内容');
    await tool('Markdown').click();
    for (const value of ['甲', '乙', '丙']) {
      await mdTool('文字').click();
      await field.fill(value);
    }
    const parts = groups.first().locator('[data-child]');
    await parts.first().dragTo(removal);
    expectState((await active.count()) === 1 && (await active.innerText()) === '丙', 'removing sibling dropped child selection');
    await undo();
    expectState((await active.count()) === 1 && (await active.innerText()) === '丙', 'undo lost child selection');
    await parts.last().click();
    await pieces.first().dragTo(removal);
    expectState((await active.count()) === 1 && (await active.innerText()) === '丙', 'removing other parent dropped child selection');
    await undo();
    await parts.last().click();
    await canvas.getByLabel('向前移动').click();
    expectState((await parts.nth(1).innerText()) === '丙' && (await active.innerText()) === '丙', 'child arrow selection');
    await undo();
    await redo();
    expectState((await active.count()) === 1 && (await active.innerText()) === '丙', 'redo lost moved child');
    await groups.first().locator('.nest-header').click();
    await allTools.click();
    await tool('Markdown').click();
    await parts.nth(1).dragTo(groups.last());
    expectState((await groups.last().locator('[data-child]').innerText()) === '丙' && (await field.inputValue()) === '丙', 'cross Markdown move');
    await text('移除子积木', blocks).click();
    expectState(!(await groups.last().locator('[data-child]').count()) && (await allTools.isVisible()), 'empty Markdown selection');
    await undo();
    expectState((await active.count()) === 1 && (await active.innerText()) === '丙', 'undo last child deletion');
    await groups.last().locator('.nest-header').click();
    await text('移除', blocks).click();
    await groups.first().locator('.nest-header').click();
    await text('移除', blocks).click();
    expectState((await panel()) === 'properties' && (await canvas.getByLabel('回复文字').isVisible()), 'stale panel after parent deletion');
    await page.setViewportSize({ width: 375, height: 812 });
    await text('移除', blocks).click();
    expectState(
      (await tool('Markdown').isVisible()) && !(await pieces.count()) && (await text('应用气泡', canvas).isDisabled()),
      'empty mobile canvas hid palette'
    );
    await undo();
    expectState(await canvas.getByLabel('回复文字').isVisible(), 'undo empty canvas');
    await redo();
    await page.setViewportSize({ width: 1366, height: 840 });
    await tool('文字').click();
    await canvas.getByLabel('回复文字').fill('继续编辑');
    for (const label of ['图片', '@发送者', '@指定用户', '链接', '卡片', '音频', '视频', '附件', '指令目录']) {
      await tool(label).click();
      check((await pieces.count()) === 2 && (await pieces.last().getAttribute('aria-pressed')) === 'true', 'selection after adding ' + label);
      await pieces.first().click();
      await pieces.last().dragTo(removal);
      check((await pieces.count()) === 1 && (await canvas.getByLabel('回复文字').inputValue()) === '继续编辑', 'wrong drop deletion ' + label);
    }
    await tool('下拉选择').click();
    const addOption = canvas.getByLabel('拖入选项');
    for (const option of ['西湖', '黄山']) {
      await addOption.click();
      await canvas.getByLabel('选项文字').fill(option);
    }
    await allTools.click();
    await tool('下拉选择').click();
    await parts.first().dragTo(groups.last());
    check((await canvas.getByLabel('选项文字').inputValue()) === '西湖', 'cross select lost option');
    await groups.first().locator('[data-child]').click();
    await groups.last().locator('[data-child]').dragTo(removal);
    check((await canvas.getByLabel('选项文字').inputValue()) === '黄山', 'foreign child removed selection');
    await text('移除选项', blocks).click();
    check(!(await groups.locator('[data-child]').count()) && (await groups.count()) === 2, 'delete last option removed parent');
    await undo();
    check((await canvas.getByLabel('选项文字').inputValue()) === '黄山', 'undo select lost option');
    await allTools.click();
    await tool('文字').click();
    check(await text('重做', canvas).isDisabled(), 'new edit retained redo');
    check(!problems.length, problems.join(', '));
    await text('取消', canvas).click();
    await answer('放弃修改');
  }
  const scopeChoice = (form, name) => form.getByRole('group', { name: '会话范围' }).getByRole('button', { name, exact: true });
  check((await scopeChoice(newCommand, '群聊和私聊').getAttribute('aria-pressed')) === 'true', 'default command scope');
  await scopeChoice(newCommand, '仅群聊').click();
  await newCommand.getByRole('textbox', { name: '触发词', exact: true }).fill('/帮助');
  await text('新增气泡', newCommand).click();
  // Leaving the only container clears the selection, not the bubble or its parent form.
  await canvas.getByLabel('回复文字').fill('');
  for (const name of ['Markdown', '按钮组', '下拉选择']) {
    await canvas.getByRole('button', { name: '添加' + name, exact: true }).click();
    check((await pieces.count()) === 1, 'expected a single ' + name);
    await allTools.click();
    check(!(await text('自定义指令加载失败').count()), 'page boundary triggered leaving single ' + name);
    await canvas.getByRole('group', { name: '消息积木' }).waitFor();
    check((await pieces.count()) === 1 && (await newCommand.isVisible()), 'return lost ' + name);
    await canvas.locator('.nest-header').click();
    await canvas.locator('.canvas-bubble').click({ position: { x: 10, y: 450 } });
    await canvas.getByRole('group', { name: '消息积木' }).waitFor();
    await text('撤销', canvas).click();
  }
  check((await newCommand.getByRole('textbox', { name: '触发词', exact: true }).inputValue()) === '/帮助', 'return lost command draft');
  await canvas.getByLabel('回复文字').fill('可用指令');
  await canvas.getByRole('button', { name: '添加指令目录', exact: true }).click();
  check((await canvas.getByLabel('回复文字').inputValue()) === '{{help.commands}}', 'catalog block missing');
  await text('应用气泡', canvas).click();
  await text('保存指令', newCommand).click();
  await newCommand.waitFor({ state: 'hidden' });
  await page.getByPlaceholder('搜索触发词、别名或回复内容').fill('/帮助');
  await text('/帮助').waitFor();
  await text('编辑').click();
  const savedCommand = page.getByRole('dialog', { name: '编辑指令' });
  await savedCommand.waitFor();
  check((await scopeChoice(savedCommand, '仅群聊').getAttribute('aria-pressed')) === 'true', 'group scope did not persist');
  await page.setViewportSize({ width: 320, height: 812 });
  await scopeChoice(savedCommand, '仅私聊').click();
  check(await savedCommand.evaluate(el => el.scrollWidth <= el.clientWidth), 'mobile command scope overflow');
  await text('编辑气泡').click();
  await canvas.getByLabel('气泡画布').waitFor();
  await canvas.getByRole('button', { name: '添加图片', exact: true }).click();
  await text('自行设计', canvas).click();
  const studio = page.getByRole('dialog', { name: '图片设计器' });
  check(await studio.evaluate(el => getComputedStyle(el).position === 'fixed' && el.clientWidth >= innerWidth - 2), 'studio stylesheet missing');
  await studio.getByText(/^图层 ·/).click();
  await text('＋ 色块', studio).click();
  const editHistory = studio.getByRole('group', { name: '编辑历史' });
  await text('撤销', editHistory).click();
  await text('重做', editHistory).click();
  check(await studio.evaluate(x => x.scrollWidth <= x.clientWidth), 'mobile studio overflows');
  await page.keyboard.press('Escape');
  await answer('取消');
  await text('应用到回复', studio).click();
  await studio.waitFor({ state: 'hidden' });
  await canvas.getByLabel('编辑设计图').waitFor();
  await text('积木', canvas.getByRole('group', { name: '气泡面板' })).click();
  await canvas.getByRole('button', { name: '添加图片', exact: true }).click();
  await canvas.getByLabel('在线图片地址').fill(new URL('./assets/lemon.svg', page.url()).href);
  await text('查看预览', canvas).click();
  const galleryPlatform = canvas.getByLabel('预览平台');
  for (const [id, size] of [
    ['qq-bot', 2],
    ['onebot', 1],
    ['qq-text', 2]
  ]) {
    await galleryPlatform.selectOption(id);
    check((await canvas.locator('.delivery-preview .bubble').count()) === size, 'gallery preview ' + id);
  }
  await text('返回编辑', canvas).click();
  await text('取消', canvas).click();
  await answer('放弃修改');
  await canvas.waitFor({ state: 'hidden' });
  check((await page.locator('.bubble-list li').count()) === 1, 'cancel changed help bubbles');
  await text('编辑气泡', savedCommand).click();
  await canvas.getByRole('button', { name: '添加Markdown', exact: true }).click();
  await mdTool('图片').click();
  const urlInput = canvas.getByLabel('在线图片地址');
  const imageUrl = new URL('./assets/lemon.svg', page.url()).href;
  const width = canvas.getByLabel('显示宽度', { exact: true });
  const height = canvas.getByLabel('显示高度', { exact: true });
  const imageSize = async () => (await width.inputValue()) + 'x' + (await height.inputValue());
  check((await imageSize()) === '208x320', 'Markdown URL default size');
  await urlInput.fill(imageUrl);
  await width.fill('0');
  check(await text('应用气泡', canvas).isDisabled(), 'invalid width was allowed');
  await text('恢复默认', canvas).click();
  check((await imageSize()) === '208x320', 'reset URL dimensions');
  await width.fill('150');
  await height.fill('100');
  await text('自行设计', canvas).click();
  await text('取消', studio).click();
  check((await urlInput.inputValue()) === imageUrl, 'cancel lost Markdown URL');
  await text('自行设计', canvas).click();
  await text('应用到回复', studio).click();
  await canvas.getByLabel('编辑设计图').waitFor();
  const nestedImage = canvas.locator('[data-md=image] img[alt="设计图实时预览"]');
  await nestedImage.waitFor();
  const canvasLabel = await canvas.getByLabel('编辑设计图').innerText();
  check(canvasLabel.includes((await imageSize()).replace('x', ' × ')), 'design should use canvas dimensions');
  await width.fill('120');
  await height.fill('80');
  check(await canvas.evaluate(x => x.scrollWidth <= x.clientWidth), 'mobile Markdown design overflow');
  await text('图片 URL', canvas).click();
  await urlInput.waitFor();
  check((await urlInput.inputValue()) === imageUrl && (await imageSize()) === '150x100', 'switch lost Markdown URL or dimensions');
  await text('自行设计', canvas).click();
  await nestedImage.waitFor();
  await text('查看预览', canvas).click();
  const platformSelect = canvas.getByLabel('预览平台');
  await platformSelect.selectOption('qq-bot');
  check(await canvas.locator('.md-picture').evaluate(el => el.offsetWidth === 120 && el.offsetHeight === 80), 'Markdown preview dimensions');
  const accountSelect = canvas.getByLabel('预判账号');
  await accountSelect.selectOption('small');
  await text('素材 22 / 100', canvas).waitFor();
  await accountSelect.selectOption('full');
  await text('素材 100 / 100', canvas).waitFor();
  check((await canvas.innerText()).includes('剩余额度可能不足'), 'missing quota warning');
  await text('刷新额度', canvas).click();
  await text('额度查询失败，请重试', canvas).waitFor();
  check(!(await text('素材 100 / 100', canvas).count()), 'failed refresh kept a stale quota');
  check((await accountSelect.inputValue()) === 'full', 'failed refresh discarded selection');
  await text('刷新额度', canvas).click();
  await text('素材 100 / 100', canvas).waitFor();
  await platformSelect.selectOption('discord');
  check((await canvas.locator('.delivery-preview .bubble').count()) === 2, 'Discord should send text then image');
  await platformSelect.selectOption('onebot');
  check((await canvas.locator('.delivery-preview .bubble').count()) === 1, 'OneBot should use segments');
  check(await canvas.evaluate(x => x.scrollWidth <= x.clientWidth), 'mobile platform preview overflow');
  await text('返回编辑', canvas).click();
  await nestedImage.waitFor();
  await page.setViewportSize({ width: 1366, height: 840 });
  const provideImage = async (target, type) => {
    await target.evaluate(async (el, type) => {
      const data = new DataTransfer();
      const pic = document.createElement('canvas');
      const blob = await new Promise(resolve => pic.toBlob(resolve));
      data.items.add(new File([blob], 'test.png', { type: 'image/png' }));
      const opts = { bubbles: true, cancelable: true };
      if (type === 'paste') el.dispatchEvent(new ClipboardEvent('paste', { ...opts, clipboardData: data }));
      else {
        const r = el.getBoundingClientRect();
        for (const event of ['dragover', 'drop'])
          el.dispatchEvent(new DragEvent(event, { ...opts, clientX: r.left + 4, clientY: r.top + 4, dataTransfer: data }));
      }
    }, type);
  };
  await provideImage(nestedImage, 'paste');
  await urlInput.waitFor();
  check((await md.locator('[data-md=image]').count()) === 1, 'paste should replace selected child');
  await text('撤销', canvas).click();
  await nestedImage.waitFor();
  await provideImage(nestedImage, 'drop');
  await md.locator('[data-md=image]').nth(1).waitFor();
  check(!(await canvas.locator('.canvas-piece[data-kind=image]').count()), 'drop escaped Markdown');
  await text('撤销', canvas).click();
  await nestedImage.waitFor();
  await md.locator('.nest-header').click();
  await provideImage(md, 'paste');
  await md.locator('[data-md=image]').nth(1).waitFor();
  await text('撤销', canvas).click();
  await nestedImage.waitFor();
  await text('应用气泡', canvas).click();
  await text('保存指令', savedCommand).click();
  await savedCommand.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1366, height: 840 });
  await text('编辑').click();
  await text('编辑气泡', savedCommand).click();
  await nestedImage.click();
  check((await imageSize()) === '120x80', 'design dimensions lost after save');
  await nestedImage.dblclick();
  await studio.waitFor();
  await text('取消', studio).click();
  await text('取消', canvas).click();
  check((await scopeChoice(savedCommand, '仅私聊').getAttribute('aria-pressed')) === 'true', 'private scope did not persist');
  await page.keyboard.press('Escape');
  await savedCommand.waitFor({ state: 'hidden' });
  {
    const commands = page.getByRole('dialog', { name: '导出自定义指令' });
    const importer = page.getByRole('dialog', { name: '导入自定义指令' });
    const transferButton = name => page.getByRole('button', { name, exact: true });
    await transferButton('导出').click();
    check(await commands.getByLabel('导出 /帮助').isChecked(), 'filtered export omitted command');
    const [download] = await Promise.all([page.waitForEvent('download'), text('导出所选 · 1', commands).click()]);
    const file = await download.path();
    const selectFile = async () => {
      await transferButton('导入').click();
      await importer.locator('input[type=file]').setInputFiles(file);
    };
    await page.setViewportSize({ width: 320, height: 812 });
    await selectFile();
    await text('跳过', importer).waitFor();
    check(await text('确认导入 · 0', importer).isDisabled(), 'should not overwrite by default');
    await importer.getByLabel('覆盖同名指令').check();
    check(await importer.evaluate(el => el.scrollWidth <= el.clientWidth), 'mobile import overflow');
    await text('确认导入 · 1', importer).click();
    await answer('取消');
    await text('取消', importer).click();
    await page.setViewportSize({ width: 1366, height: 840 });
    await transferButton('删除').click();
    await answer('删除');
    await text('/帮助').waitFor({ state: 'hidden' });
    await selectFile();
    await text('确认导入 · 1', importer).click();
    await importer.waitFor({ state: 'hidden' });
    await page.getByPlaceholder('搜索触发词、别名或回复内容').fill('/帮助');
    await text('编辑').click();
    check((await scopeChoice(savedCommand, '仅私聊').getAttribute('aria-pressed')) === 'true', 'import lost permission');
    await text('编辑气泡', savedCommand).click();
    await nestedImage.click();
    check((await imageSize()) === '120x80', 'import lost Markdown design');
    await text('取消', canvas).click();
    await page.keyboard.press('Escape');
    await savedCommand.waitFor({ state: 'hidden' });
  }
  let count = 0;
  for (const width of [1366, 961, 960, 768, 375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    if (width === 375) await page.locator('main .theme').click();
    for (let i = 0; i < 14; i++) {
      const mobile = await page.locator('nav .menu').isVisible();
      if (mobile) await page.locator('nav .menu').click();
      const link = page.locator((mobile ? 'dialog' : 'nav') + ' .links button').nth(i);
      const name = await link.innerText();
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
  check(!errors.length, errors.join(', '));
  return (
    'passed fields, button groups, sidebar, data tables, JS/CSS recovery, hidden drafts, slow saves, keyboard, filters, gaps, market, members, asset retry, mobile designer and ' +
    count +
    ' layout checks'
  );
}

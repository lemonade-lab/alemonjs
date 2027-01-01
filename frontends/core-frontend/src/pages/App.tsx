import { LazyDialog } from '@/components/ui/lazy-dialog';
import { watchKeyboardViewport } from './keyboardViewport';
import { Navigation, pageUrl, readPage, sections } from './navigation';
import type { Rule } from './CommandTransfer';
import { Users, KeyRound, LogOut, FileCog, FileClock, ShieldAlert, ArrowLeft, ListChecks, ToggleRight, FileUp } from 'lucide-preact';
import { Sidebar } from '@/components/ui/sidebar';
import { DraftContext, useDraftGuard } from './drafts';
import { AlertDialogProvider } from '@/components/ui/alert-dialog';
import { Loading } from '@/components/ui/skeleton';
import type { ComponentChildren } from 'preact';
import { useErrorBoundary } from 'preact/hooks';
import { lazy, Suspense } from 'preact/compat';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import {
  Radio,
  LayoutDashboard,
  Boxes,
  Settings2,
  Activity,
  Store,
  History,
  MessagesSquare,
  RefreshCw,
  ShieldCheck,
  Bell,
  CircleUser,
  ChevronDown,
  Terminal,
  Route,
  Clock,
  Globe,
  Download,
  Command,
  SlidersHorizontal,
  X,
  ArrowUpRight,
  AlertTriangle
} from 'lucide-preact';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import Performance from './Performance';

import { Theme } from './Theme';
import { useVisiblePoll } from './useVisiblePoll';
import { memberState, Login, type Session } from './Access';

import { Toast, type Notice } from '@/components/ui/toast';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RuntimeApp } from '@/api/runtime';
import { admin, AdminError, sessionChanges, type State } from '@/api/console';
import { ConsoleContext, Dialog, SavingFields } from './shared';

const AppPanel = lazy(() => import('./AppPanel'));
const PasswordDialog = lazy(() => import('./PasswordDialog'));
const Apps = lazy(() => import('./Settings').then(m => ({ default: m.Apps })));
const Settings = lazy(() => import('./Settings').then(m => ({ default: m.Settings })));
const Market = lazy(() => import('./Market'));

const Connections = lazy(() => import('./Connections'));
const Operations = lazy(() => import('./Operations'));
const Offline = lazy(() => import('./Offline'));
const Traces = lazy(() => import('./Traces'));
const Logs = lazy(() => import('./Logs'));
const Roles = lazy(() => import('./Roles'));
const pages = [
  '运行概览',
  '应用管理',
  '性能监控',
  '应用市场',
  '安装记录',
  '框架配置',
  '角色与权限',
  '实时日志',
  '消息追踪',
  '消息调试',
  '更新中心',
  '作用范围',
  '指令管理',
  '配置历史',
  '维护与流量',
  '异常告警',
  '定时任务',
  '平台连接',
  '异常应用',
  '插件配置',
  '指令转移',
  '配置文件管理',
  '成员管理',
  '安全模式',
  '指令规则',
  '消息处理',
  '事件开关'
];
const groups = {
  工作台: [0, 2, 17, 7, 8, 9],
  应用管理: [1, 18, 19, 11, 12, 24, 20],
  应用市场: [3, 4, 10],
  运行管理: [14, 15, 16, 23],
  框架配置: [5, 25, 26, 21, 13],
  访问控制: [6, 22]
};
const icons = [
  LayoutDashboard,
  Boxes,
  Activity,
  Store,
  History,
  Settings2,
  ShieldCheck,
  Terminal,
  Route,
  MessagesSquare,
  Download,
  Globe,
  Command,
  History,
  SlidersHorizontal,
  Bell,
  Clock,
  Radio,
  AlertTriangle,
  Settings2,
  FileUp,
  FileCog,
  Users,
  ShieldAlert,
  ListChecks,
  FileClock,
  ToggleRight
];
function Icon({ i }: { i: number }) {
  const Glyph = icons[i] ?? MessagesSquare;
  return <Glyph size={17} aria-hidden='true' />;
}
const destinations = Object.entries(groups).flatMap(([group, ids]) => ids.map(id => ({ id, group, label: pages[id], icon: <Icon i={id} /> })));
export default function App() {
  useLayoutEffect(watchKeyboardViewport, []);
  return (
    <AlertDialogProvider>
      <ConsoleApp />
    </AlertDialogProvider>
  );
}
function PageBoundary({ name, home, children }: { name: string; home: () => void; children: ComponentChildren }) {
  const [error] = useErrorBoundary();
  if (!error) return <>{children}</>;
  // A rejected dynamic import can stay cached until the document is reloaded.
  return (
    <Card role='alert'>
      <h2>{name}加载失败</h2>
      <p>请检查网络后重新载入控制台。重新载入需要再次登录，也可以先返回概览。</p>
      <div className='actions mt-4'>
        <Button variant='default' onClick={() => location.reload()}>
          重新载入控制台
        </Button>
        <Button onClick={home}>返回概览</Button>
      </div>
    </Card>
  );
}
function ConsoleApp() {
  const { drafts, allow } = useDraftGuard();
  const [range, chooseRange] = useState('15');
  const [reload, remount] = useState(0);
  const [filter, setFilter] = useState('');
  const [showAll, setShowAll] = useState(false);
  const [page, go] = useState(0);
  const [detail, selectDetail] = useState('');
  const [rules, setRules] = useState<Rule[]>([]);
  const previous = useRef('');
  const resolving = useRef(false);
  const panelIds = useRef(new Map<string, number>()).current;
  const panelId = (name: string) => {
    const existing = panelIds.get(name);
    if (existing !== undefined) return existing;
    const id = pages.length + panelIds.size;
    panelIds.set(name, id);
    return id;
  };
  const [runtime, setRuntime] = useState<RuntimeApp[]>([]);
  const [online, status] = useState(false);
  const [session, setSession] = useState<Session>();
  const member = session?.method === 'member';
  const token = session?.token ?? '';
  const active = useRef<Session | undefined>(undefined);
  const restore = useRef(true);
  function reset() {
    restore.current = false;
    showMenu('');
    active.current = undefined;
    chooseRange('15');
    pending(false);
    publish([]);
    setConfigScope('');
    notify('');
    update(undefined);
    setSession(undefined);
    setRuntime([]);
    fail('');
    setEditingPassword(false);
    setFilter('');
    go(0);
    setRules([]);
    selectDetail('');
    previous.current = '';
    history.replaceState(null, '', location.pathname + location.search);
  }
  const expiry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function expire() {
    if (!session || active.current !== session) return;
    reset();
    notify('管理会话已结束，请重新登录');
  }
  useEffect(() => {
    if (!session) return;
    expiry.current = setTimeout(expire, session.remainingMs);
    return () => clearTimeout(expiry.current);
  }, [session]);
  async function verifySession() {
    try {
      const result = await admin<{ remainingMs: number; runtime?: RuntimeApp[] }>(token, 'auth-session', '', {
        runtime: page < 2 || page === 18 || page >= pages.length
      });
      if (active.current !== session) return;
      status(true);
      if (result.runtime) setRuntime(result.runtime);
      clearTimeout(expiry.current);
      expiry.current = setTimeout(expire, result.remainingMs);
    } catch (e) {
      if (active.current !== session) return;
      if (e instanceof AdminError && (e.status === 401 || e.status === 403)) expire();
      else status(false);
    }
  }
  useVisiblePoll(!!session, 30000, verifySession);
  useEffect(() => {
    const channel = sessionChanges;
    if (!session || !channel) return;
    channel.onmessage = verifySession;
    return () => {
      channel.onmessage = null;
    };
  }, [session, page]);
  const [configScope, setConfigScope] = useState('');
  const [menu, showMenu] = useState<'' | '导航' | '账户与安全'>('');
  const [editingPassword, setEditingPassword] = useState(false);
  const toggleNavigation = useCallback((open: boolean) => showMenu(open ? '导航' : ''), []);
  const [state, update] = useState<State>();
  const [busy, pending] = useState(false);
  const [notices, publish] = useState<Notice[]>([]);
  const sequence = useRef(0);
  const announce = (message: string) => {
    const notice = { id: ++sequence.current, message };
    publish(current => [...current.filter(n => n.message !== message).slice(-1), notice]);
  };
  const dismiss = useCallback((id: number) => publish(current => current.filter(item => item.id !== id)), []);
  const [notice, notify] = useState('');
  const [error, fail] = useState('');
  useEffect(() => {
    if (notice) {
      const timer = setTimeout(() => notify(''), 3200);
      return () => clearTimeout(timer);
    }
  }, [notice]);
  async function save(action: string, body?: unknown) {
    if (!state || !session) return;
    pending(true);
    fail('');
    try {
      const result = member ? await memberState(token) : await admin(token, action, state.revision, body);

      if (active.current !== session) return;
      update(result);
      setRuntime(result.runtime);
      status(true);
      setEditingPassword(false);
      if (action === 'split') announce(`已拆分 ${result.movedCount} 个插件的配置`);
      else if (action === 'merge') announce(`已将 ${result.movedCount} 个插件的配置合并回主文件`);
      else if (action === 'reconnect') announce('已提交重连请求');
      else announce(action === 'state' ? '已同步运行状态' : '已保存');
      return result;
    } catch (e) {
      if (active.current !== session) return;
      if (e instanceof AdminError && (e.status === 401 || e.status === 403)) {
        reset();
        notify(e.message);
        return;
      }
      fail(e instanceof Error ? e.message : '请求失败');
      if (action === 'plugin' && state && (body as { operation?: string })?.operation !== 'options') {
        try {
          const latest = await admin(token);
          if (active.current !== session) return;
          update(latest);
          setRuntime(latest.runtime);
        } catch {
          if (active.current === session) status(false);
        }
      } else if (!(e instanceof AdminError)) status(false);
    } finally {
      if (active.current === session) pending(false);
    }
  }
  useLayoutEffect(() => {
    if (!session) return;
    document.querySelector('nav [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    window.scrollTo(0, 0);
  }, [page, session]);
  async function navigate(i: number, status = '', target = '', saved = false, back = false) {
    if (!session || active.current !== session || (member && i < pages.length)) return;
    const moving = i !== page || target !== detail;
    if (moving && !saved && busy) return;
    if (moving && !saved && !(sections.includes(page) && sections.includes(i))) {
      if (resolving.current) return;
      resolving.current = true;
      try {
        if (!(await allow()) || active.current !== session) return;
      } finally {
        resolving.current = false;
      }
    }
    showMenu('');
    if (moving || status) setFilter(status);
    if (!moving) window.scrollTo(0, 0);
    const url = pageUrl(i, target, panelIds);
    if (!member && !back && url !== location.hash) history.pushState(null, '', url);
    previous.current = url;
    selectDetail(target);
    go(i);
  }
  useEffect(() => {
    if (!session || member) return;
    const change = async () => {
      const next = readPage(panelId);
      await navigate(next.page, '', next.detail, false, true);
      if (active.current === session && location.hash !== previous.current) history.pushState(null, '', previous.current);
    };
    window.addEventListener('popstate', change);
    return () => window.removeEventListener('popstate', change);
  });
  if (!session || !state) {
    return (
      <Login
        restore={restore.current}
        message={error || notice}
        enter={(next, data) => {
          panelIds.clear();
          if (next.method === 'member') {
            go(pages.length);
            history.replaceState(null, '', location.pathname + location.search);
          } else {
            const initial = readPage(panelId);
            go(initial.page);
            selectDetail(initial.detail);
            previous.current = pageUrl(initial.page, initial.detail, panelIds);
            history.replaceState(null, '', previous.current);
          }
          active.current = next;
          setSession(next);
          update(data);
          setRuntime(data.runtime);
          status(true);
          fail('');
          notify(next.method === 'code' ? '验证成功，可在「账户与安全」设置固定密码' : '');
        }}
      />
    );
  }
  const panels = runtime.flatMap(app => {
    const label = app.capabilities?.panelTitle;
    if (app.kind !== 'plugin' || app.status !== 'ready' || !app.enabled || !app.capabilities?.web || !label) return [];
    const id = panelId(app.name);
    return [{ id, name: app.name, label, group: '应用面板', icon: <Icon i={id} /> }];
  });
  const panel = panels.find(item => item.id === page);
  const items = member ? panels : [...destinations, ...panels];
  const parents: Record<number, number> = { 18: 1, 19: 1, 20: 12, 21: 5, 22: 6, 23: 0, 24: detail.startsWith('import:') ? 20 : 12, 25: 5, 26: 5 };
  const title = panel?.label ?? pages[page] ?? '应用面板';
  const failed = runtime.filter(a => a.status === 'failed');
  const feedback = (error || notice) && (
    <Alert className='feedback row' variant={error ? 'destructive' : 'default'} role={error ? 'alert' : 'status'}>
      <div>{error || notice}</div>
      <Button
        variant='ghost'
        size='icon'
        aria-label='关闭提示'
        onClick={() => {
          fail('');
          notify('');
        }}
      >
        <X aria-hidden='true' />
      </Button>
    </Alert>
  );
  const back =
    page in parents ? (
      <Button className='up-link' variant='ghost' onClick={() => navigate(parents[page])}>
        <ArrowLeft aria-hidden='true' />
        返回{pages[parents[page]]}
      </Button>
    ) : null;
  return (
    <ConsoleContext.Provider value={{ state, token, busy, save, feedback }}>
      <DraftContext.Provider value={drafts}>
        <Navigation.Provider
          value={{ page, detail, rules, setRules, open: (i, target) => void navigate(i, '', target), saved: i => void navigate(i, '', '', true) }}
        >
          <div className='shell' data-page={panel ? 'panel' : page}>
            <div className='console-bar'>
              <Button variant='ghost' className='account' title='账户与安全' aria-label='账户与安全' onClick={() => showMenu('账户与安全')}>
                <CircleUser />
                <span>{member ? '成员' : '管理员'}</span>
                <ChevronDown />
              </Button>
              {back}
              <div className='bar-status' title={'v' + import.meta.env.FRAMEWORK_VERSION}>
                <i data-online={online} />
                {online ? '服务在线' : '服务离线'}
              </div>
              {!member && (
                <Button variant='ghost' size='icon' aria-label='查看异常告警' onClick={() => navigate(15)}>
                  <Bell />
                </Button>
              )}
            </div>
            <Sidebar
              back={back}
              items={items}
              current={page}
              select={navigate}
              mobileOpen={menu === '导航'}
              onMobileChange={toggleNavigation}
              account={() => showMenu('账户与安全')}
              failed={member ? 0 : failed.length}
            />
            <main
              key={reload}
              onFocusIn={e => {
                const field = e.target;
                if (!(field instanceof HTMLElement) || !field.matches('input,textarea,select')) return;
                if (field.closest('dialog')) return;
                const bar = e.currentTarget.querySelector('.saveBar');
                requestAnimationFrame(() => {
                  if (document.activeElement !== field) return;
                  const bounds = field.getBoundingClientRect();
                  if (window.innerHeight <= 320) {
                    // At high browser zoom keep the label and input together when they fit.
                    const label = field.closest('.item')?.querySelector('label');
                    const header = document.querySelector('.console-bar');
                    const top = (header?.getBoundingClientRect().bottom ?? 0) + 8;
                    const bottom = window.innerHeight - 8;
                    const start = Math.min(label?.getBoundingClientRect().top ?? bounds.top, bounds.top);
                    const y = bounds.bottom - start <= bottom - top ? start : bounds.top;
                    if (y < top || bounds.bottom > bottom) window.scrollBy({ top: y - top, behavior: 'instant' });
                  } else if (bar?.isConnected && bounds.bottom > bar.getBoundingClientRect().top) {
                    field.scrollIntoView({ block: 'center' });
                  }
                });
              }}
            >
              <h1 className='sr-only'>
                {state?.safe && page !== 23 ? '安全模式 · ' : ''}
                {title}
              </h1>
              <div
                aria-label='控制台通知'
                role='region'
                className='console-notices pointer-events-none fixed bottom-4 right-4 z-50 grid w-80 max-w-[calc(100vw-2rem)] gap-2'
              >
                {notices.map(notice => (
                  <Toast key={notice.id} notice={notice} dismiss={dismiss} />
                ))}
              </div>
              {feedback}
              {!member && page === 0 && (
                <>
                  {state.safe && (
                    <div className='recovery'>
                      <h2>安全模式</h2>
                      <p>第三方插件、平台和业务任务未启动。请检查异常应用或恢复配置。</p>
                      <div className='actions'>
                        {[1, 7, 13, 23].map(i => (
                          <Button key={i} onClick={() => navigate(i)}>
                            {pages[i]}
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className='overview-summary'>
                    <div className='orbit' aria-hidden='true'>
                      <img src='./assets/console-bot.svg' alt='' />
                    </div>
                    <div className='overview-brand'>
                      <img width='32' src='./assets/lemon.svg' alt='' />
                      ALemonJS
                      <Badge variant={online ? 'secondary' : 'destructive'}>{online ? '运行中' : '离线'}</Badge>
                      <small>v{import.meta.env.FRAMEWORK_VERSION}</small>
                    </div>
                    <div className='stats'>
                      {['运行应用', '异常应用', '加载中', '已停止'].map((title, i) => (
                        <Button key={title} onClick={() => (i === 1 ? navigate(18) : navigate(1, ['ready', 'failed', 'loading', 'disposed'][i]))}>
                          <small>
                            {i === 1 ? <AlertTriangle size={17} aria-hidden='true' /> : <Icon i={[1, 2, 2, 4][i]} />}
                            {title}
                          </small>
                          <strong>
                            {[
                              runtime.filter(a => a.status === 'ready').length,
                              failed.length,
                              runtime.filter(a => a.status === 'loading').length,
                              runtime.filter(a => a.status === 'disposed').length
                            ][i] ?? '—'}
                          </strong>
                        </Button>
                      ))}
                    </div>
                  </div>
                  {failed.slice(0, 3).map(a => (
                    <Alert variant='warning' key={a.name}>
                      {a.name} · {a.error?.message || '加载失败'}
                      <Button variant='ghost' size='sm' onClick={() => navigate(7, a.name)}>
                        查看日志
                      </Button>
                    </Alert>
                  ))}
                  <Card>
                    <div className='row'>
                      <h2>运行检查</h2>
                      <div className='actions'>
                        <Button onClick={() => navigate(2)}>
                          查看性能 <ArrowUpRight aria-hidden='true' />
                        </Button>
                        <Button onClick={() => navigate(failed.length ? 18 : 1)}>
                          {failed.length ? '查看异常 · ' + failed.length : '管理应用'} <ArrowUpRight aria-hidden='true' />
                        </Button>
                      </div>
                    </div>
                    <Performance compact range={range} />
                    {!failed.length && <p>{runtime.length ? '未发现应用加载失败' : '暂无运行记录'}</p>}
                  </Card>
                  <Card>
                    <div className='row'>
                      <h2>快捷操作</h2>
                      <Button variant='ghost' aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
                        {showAll ? '收起' : '展开全部'}
                        <ChevronDown />
                      </Button>
                    </div>
                    <div className='quick-actions footer'>
                      {items
                        .filter(item => item.id !== 0 && (showAll || [7, 10, 9, panels[0]?.id ?? 5].includes(item.id)))
                        .map(({ id: i, label }) => (
                          <Button key={i} onClick={() => navigate(i)}>
                            <Icon i={i} />
                            <span>
                              {label}
                              {!showAll && (
                                <small>
                                  {(
                                    { 7: '查找运行事件与错误', 10: '检查插件可用版本', 9: '使用隔离样本测试', 5: '管理服务与消息处理' } as Record<
                                      number,
                                      string
                                    >
                                  )[i] ?? '进入应用面板'}
                                </small>
                              )}
                            </span>
                            <ArrowUpRight />
                          </Button>
                        ))}
                    </div>
                  </Card>
                </>
              )}
              <PageBoundary key={sections.includes(page) ? 5 : page} name={title} home={() => navigate(member ? pages.length : 0)}>
                <Suspense fallback={<Loading>正在加载页面…</Loading>}>
                  {!member && page === 7 && <Logs key={token} initial={filter} trace={id => navigate(8, id)} />}
                  {!member && page >= 10 && page <= 16 && <Operations index={page - 10} key={page} />}
                  {!member && page === 17 && <Connections />}
                  {!member && page === 9 && <Offline key={token} />}
                  {!member && page === 8 && <Traces key={token} initial={filter} logs={id => navigate(7, id)} />}
                  {!member && (page === 6 || page === 22) && <Roles key={reload} />}
                  {!member && [20, 24].includes(page) && <Operations index={2} />}
                  {!member && page === 23 && <Operations index={0} />}
                  {[1, 18, 19].includes(page) && (
                    <Apps
                      openPanel={name => {
                        const target = panels.find(item => item.name === name);
                        if (target) return () => void navigate(target.id);
                      }}
                      logs={name => navigate(7, name)}
                      runtime={runtime}
                      filter={page === 18 ? 'failed' : filter}
                      setFilter={setFilter}
                    />
                  )}
                  {page === 2 && <Performance range={range} chooseRange={chooseRange} />}
                  {(page === 3 || page === 4) && <Market key={page} history={page === 4} />}
                  {page >= pages.length &&
                    (panel ? (
                      <AppPanel key={panel.name} name={panel.name} title={title} />
                    ) : (
                      <Alert>{member ? '暂无可用应用，请联系管理员检查授权。' : '应用已停止，请在应用管理中检查状态。'}</Alert>
                    ))}
                  {(sections.includes(page) || page === 21) && (
                    <SavingFields>
                      <Settings key={state.revision} scope={configScope} select={setConfigScope} />
                    </SavingFields>
                  )}
                </Suspense>
              </PageBoundary>
            </main>
          </div>
        </Navigation.Provider>
        {editingPassword && (
          <LazyDialog name='密码设置' close={() => setEditingPassword(false)}>
            <PasswordDialog
              session={session}
              close={() => setEditingPassword(false)}
              changed={() => {
                reset();
                notify('密码已保存，请重新登录');
              }}
            />
          </LazyDialog>
        )}
        {menu === '账户与安全' && (
          <Dialog title={menu} close={() => showMenu('')}>
            <div className='stack account-actions'>
              <div className='account-info'>
                <strong>{member ? '成员' : '管理员'} · ALemonJS</strong>
                <p>
                  {online ? '服务在线' : '服务离线'} · v{import.meta.env.FRAMEWORK_VERSION}
                </p>
              </div>
              <Theme menu />
              <Button
                className='menu-action'
                variant='ghost'
                title='刷新'
                disabled={busy}
                onClick={async () => {
                  showMenu('');
                  if (!(await allow('刷新页面'))) return;
                  const dirty = drafts.size > 0;
                  if ((await save('state')) && (dirty || panel || [6, 17, 19, 20, 22, 23, 24].includes(page))) remount(v => v + 1);
                }}
              >
                <RefreshCw className={busy ? 'motion-safe:animate-spin' : ''} aria-hidden='true' />
                <span>刷新当前页面</span>
              </Button>
              {!member && session.method !== 'workbench' && (
                <Button
                  className='menu-action'
                  variant='ghost'
                  disabled={busy}
                  onClick={async () => {
                    if (!(await allow('修改密码'))) return;
                    showMenu('');
                    setEditingPassword(true);
                  }}
                >
                  <KeyRound aria-hidden='true' />
                  {session.method === 'code' ? '设置固定密码' : '修改密码'}
                </Button>
              )}
              <Button
                variant='ghost'
                className='menu-action sign-out'
                disabled={busy}
                onClick={async () => {
                  if (!(await allow('退出管理'))) return;
                  try {
                    await admin(token, 'auth-logout', '', {});
                    if (active.current === session) reset();
                  } catch (e) {
                    if (active.current !== session) return;
                    if (e instanceof AdminError && e.status === 401) reset();
                    else fail('服务端未确认退出，请重试');
                  }
                }}
              >
                <LogOut aria-hidden='true' />
                退出管理
              </Button>
            </div>
          </Dialog>
        )}
      </DraftContext.Provider>
    </ConsoleContext.Provider>
  );
}

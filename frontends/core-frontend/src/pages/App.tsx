import { Sidebar } from '@/components/ui/sidebar';
import { DraftContext, useDraftGuard } from './drafts';
import { AlertDialogProvider } from '@/components/ui/alert-dialog';
import { CommandMenu } from '@/components/ui/command';
import { Loading } from '@/components/ui/skeleton';
import type { ComponentChildren } from 'preact';
import { useErrorBoundary } from 'preact/hooks';
import { lazy, Suspense } from 'preact/compat';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import {
  LayoutDashboard,
  Boxes,
  Settings2,
  Activity,
  Store,
  History,
  MessagesSquare,
  RefreshCw,
  ShieldCheck,
  X,
  ArrowUpRight,
  AlertTriangle
} from 'lucide-preact';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import Performance from './Performance';
import { AppPanel } from './AppPanel';

import { Theme } from './Theme';
import { useVisiblePoll } from './useVisiblePoll';
import { memberState, Login, PasswordDialog, type Session } from './Access';

import { Toast, type Notice } from '@/components/ui/toast';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RuntimeApp } from '@/api/runtime';
import { admin, AdminError, sessionChanges, type State } from '@/api/console';
import { ConsoleContext, Dialog, SavingFields } from './shared';

const Apps = lazy(() => import('./Settings').then(m => ({ default: m.Apps })));
const Settings = lazy(() => import('./Settings').then(m => ({ default: m.Settings })));
const Market = lazy(() => import('./Market'));

const Operations = lazy(() => import('./Operations'));
const Offline = lazy(() => import('./Offline'));
const Traces = lazy(() => import('./Traces'));
const Logs = lazy(() => import('./Logs'));
const Roles = lazy(() => import('./Roles'));
const pages = ['运行概览', '应用管理', '性能监控', '应用市场', '安装记录', '框架配置', '角色与权限', '实时日志', '消息追踪', '消息调试','更新中心','作用范围','指令管理','配置历史','维护与流量','异常告警','定时任务'];
const groups = { 工作台: [0, 2, 7, 8, 9], 应用: [1, 3, 4, 10, 11, 12], 运行管理: [14, 15, 16], 系统: [5, 13, 6] };
const icons = [LayoutDashboard, Boxes, Activity, Store, History, Settings2, ShieldCheck, History, Activity, MessagesSquare,RefreshCw,ShieldCheck,MessagesSquare,History,Settings2,AlertTriangle,Activity];
function Icon({ i }: { i: number }) {
  const Glyph = icons[i] ?? MessagesSquare;
  return <Glyph size={17} aria-hidden='true' />;
}
const destinations = Object.entries(groups).flatMap(([group, ids]) => ids.map(id => ({ id, group, label: pages[id], icon: <Icon i={id} /> })));
export default function App() {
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
  const [page, go] = useState(0);
  const panelIds = useRef(new Map<string, number>()).current;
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
      const result = await admin<{ remainingMs: number; runtime?: RuntimeApp[] }>(token, 'auth-session', '', { runtime: page < 2 || page >= pages.length });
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
    if (!session || !sessionChanges) return;
    sessionChanges.onmessage = verifySession;
    return () => {
      sessionChanges.onmessage = null;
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
    publish(current => [...current.slice(-1), notice]);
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
  async function navigate(i: number, status = '') {
    if (busy && drafts.size) return;
    if (i !== page && !(await allow())) return;

    showMenu('');
    if (i !== page || status) setFilter(status);
    if (page === i) window.scrollTo(0, 0);

    go(i);
  }
  if (!session || !state) {
    return (
      <Login
        restore={restore.current}
        message={error || notice}
        enter={(next, data) => {
          panelIds.clear();
          if (next.method === 'member') go(pages.length);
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
  const panels = runtime
    .filter(app => app.kind === 'plugin' && app.status === 'ready' && app.enabled && app.capabilities?.web && app.capabilities.panelTitle)
    .map(app => {
      if (!panelIds.has(app.name)) panelIds.set(app.name, pages.length + panelIds.size);
      const id = panelIds.get(app.name)!;
      return { id, name: app.name, label: app.capabilities.panelTitle!, group: '应用面板', icon: <Icon i={id} /> };
    });
  const panel = panels.find(item => item.id === page);
  const items = member ? panels : [...destinations, ...panels];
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
  return (
    <ConsoleContext.Provider value={{ state, token, busy, save, feedback }}>
      <DraftContext.Provider value={drafts}>
        <div className='shell'>
          <Sidebar
            items={items}
            current={page}
            select={navigate}
            mobileOpen={menu === '导航'}
            onMobileChange={toggleNavigation}
            header={
              <div className='brand'>
                <img src='./assets/lemon.svg' width={32} height={32} alt='' />
                <span>ALemonJS</span>
              </div>
            }
            footer={
              <>
                <Button className='account' title='账户与安全' aria-label='账户与安全' onClick={() => showMenu('账户与安全')}>
                  <ShieldCheck aria-hidden='true' />
                  <span>账户与安全</span>
                </Button>
                <small title={(online ? '服务在线' : '服务离线') + ' · v' + import.meta.env.FRAMEWORK_VERSION}>
                  <span className={online ? 'online' : 'warn'}>
                    ● <span>{online ? '服务在线' : '服务离线'}</span>
                  </span>
                  <span>　v{import.meta.env.FRAMEWORK_VERSION}</span>
                </small>
              </>
            }
          />

          <main
            key={reload}
            onFocusIn={e => {
              const field = e.target;
              if (!(field instanceof HTMLElement) || !field.matches('input,textarea,select')) return;
              const bar = e.currentTarget.querySelector('.saveBar');
              if (bar)
                requestAnimationFrame(() => {
                  if (document.activeElement === field && bar.isConnected && field.getBoundingClientRect().bottom > bar.getBoundingClientRect().top)
                    field.scrollIntoView({ block: 'center' });
                });
            }}
          >
            <header className='row'>
              <h1>{state?.safe?'安全模式 · ':''}{title}</h1>
              <div className='actions'>
                <CommandMenu items={items} select={navigate} />
                <Theme />
                {!online && <Badge variant='destructive'>服务离线</Badge>}
                <Button
                  disabled={busy}
                  onClick={async () => {
                    if (!(await allow('刷新页面'))) return;
                    const dirty = drafts.size > 0;
                    if ((await save('state')) && (dirty || page === 6)) remount(v => v + 1);
                  }}
                >
                  <RefreshCw className={busy ? 'motion-safe:animate-spin' : ''} aria-hidden='true' /> 刷新
                </Button>
              </div>
            </header>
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
                <div className='stats'>
                  {['运行应用', '异常应用', '加载中', '已停止'].map((title, i) => (
                    <Button key={title} onClick={() => navigate(1, ['ready', 'failed', 'loading', 'disposed'][i])}>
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
                <Card>
                  <div className='row'>
                    <h2>运行检查</h2>
                    <div className='actions'>
                      <Button onClick={() => navigate(2)}>
                        查看性能 <ArrowUpRight aria-hidden='true' />
                      </Button>
                      <Button onClick={() => navigate(1, failed.length ? 'failed' : '')}>
                        {failed.length ? '查看异常 · ' + failed.length : '管理应用'} <ArrowUpRight aria-hidden='true' />
                      </Button>
                    </div>
                  </div>
                  <Performance compact range={range} />
                  {failed.slice(0, 3).map(a => (
                    <Alert variant='warning' key={a.name}>
                      {a.name} · {a.error?.message || '加载失败'}
                    </Alert>
                  ))}
                  {!failed.length && <p>{runtime.length ? '未发现应用加载失败' : '暂无运行记录'}</p>}
                </Card>
                <Card>
                  <h2>快捷操作</h2>
                  <div className='quick-actions footer'>
                    {items
                      .filter(item => item.id !== 0)
                      .map(({ id: i, label }) => (
                        <Button key={i} onClick={() => navigate(i)}>
                          <Icon i={i} />
                          {label}
                        </Button>
                      ))}
                  </div>
                </Card>
              </>
            )}
            <PageBoundary key={page} name={title} home={() => navigate(member ? pages.length : 0)}>
              <Suspense fallback={<Loading>正在加载页面…</Loading>}>
                {!member && page === 7 && <Logs key={token} initial={filter} trace={id => navigate(8, id)} />}
                {!member && page >= 10 && page < pages.length && <Operations index={page-10} key={page} />}
                {!member && page === 9 && <Offline key={token} />}
                {!member && page === 8 && <Traces key={token} initial={filter} logs={id => navigate(7, id)} />}
                {!member && page === 6 && <Roles key={reload} />}
                {page === 1 && <Apps runtime={runtime} filter={filter} setFilter={setFilter} />}
                {page === 2 && <Performance range={range} chooseRange={chooseRange} />}
                {(page === 3 || page === 4) && <Market key={page} history={page === 4} />}
                {page >= pages.length &&
                  (panel ? (
                    <AppPanel key={panel.name} name={panel.name} title={title} />
                  ) : (
                    <Alert>{member ? '暂无可用应用，请联系管理员检查授权。' : '应用已停止，请在应用管理中检查状态。'}</Alert>
                  ))}
                {page === 5 && (
                  <SavingFields>
                    <Settings key={state.revision} scope={configScope} select={setConfigScope} />
                  </SavingFields>
                )}
              </Suspense>
            </PageBoundary>
          </main>
        </div>
        {editingPassword && (
          <PasswordDialog
            session={session}
            close={() => setEditingPassword(false)}
            changed={() => {
              reset();
              notify('密码已保存，请重新登录');
            }}
          />
        )}
        {menu === '账户与安全' && (
          <Dialog title={menu} close={() => showMenu('')}>
            <div className='stack'>
              <p>
                {online ? '服务在线' : '服务离线'} · v{import.meta.env.FRAMEWORK_VERSION}
              </p>
              {!member && (
                <Button
                  disabled={busy}
                  onClick={async () => {
                    if (!(await allow('修改密码'))) return;
                    showMenu('');
                    setEditingPassword(true);
                  }}
                >
                  {session.method === 'code' ? '设置固定密码' : '修改密码'}
                </Button>
              )}
              <Button
                variant='destructive'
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
                退出管理
              </Button>
            </div>
          </Dialog>
        )}
      </DraftContext.Provider>
    </ConsoleContext.Provider>
  );
}

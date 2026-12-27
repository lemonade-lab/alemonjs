import Performance from './Performance';
import Market from './Market';
import Social from './Social';
import EventReplies from './EventReplies';
import { Theme } from './Theme';
import { useVisiblePoll } from './useVisiblePoll';
import { Login, PasswordDialog, type Session } from './Access';
import Workflows from './Workflows';
import { Simulator, Traces } from './Debug';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RuntimeApp } from '@/api/runtime';
import { admin, AdminError, type State } from '@/api/console';
import { ConsoleContext, Dialog, Gallery, Upload } from './shared';
import Commands from './Commands';
import { Apps, Settings } from './Settings';

const pages = [
  '运行概览',
  '应用管理',
  '指令中心',
  '帮助菜单',
  '素材库',
  '框架配置',
  '模拟对话',
  '事件追踪',
  '自动化工作流',
  '事件响应',
  '性能监控',
  '应用市场',
  '安装记录',
  '好友管理',
  '群聊管理',
  '申请管理'
];
const groups = { 工作台: [0, 10], 应用: [1, 11, 12], 社交管理: [13, 14, 15], 消息与内容: [9, 2, 3, 4], 自动化: [8], 开发与调试: [6, 7], 系统: [5] };
const paths = [
  'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  'M12 2 2 7l10 5 10-5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  'M4 5l7 7-7 7 M13 19h7',
  'M3 4h6l3 2 3-2h6v15h-6l-3 2-3-2H3z M12 6v15',
  'M3 3h18v18H3z M3 17l6-6 4 4 3-3 5 5 M15 7h1v1h-1z',
  'M4 6h16 M4 12h16 M4 18h16 M9 3v6 M16 9v6 M8 15v6',
  'M4 4h16v13H9l-5 4z M8 9h8 M8 13h5',
  'M2 12h5l3-8 4 16 3-8h5',
  'M3 3h6v6H3z M15 15h6v6h-6z M9 6h9v9 M3 15h6v6H3z M6 9v6',
  'M4 4h16v12H9l-5 4z M15 10H9m3-3-3 3 3 3',
  'M3 20h18M5 16V9m7 7V4m7 12v-5',
  'M4 9h16v12H4z M3 9l3-6h12l3 6 M10 21v-7h4v7',
  'M4 4v6h6 M4 10a9 9 0 1 1 0 5 M12 7v6l4 2',
  'M8 12a4 4 0 1 0 0-8 4 4 0 1 0 0 8M2 21v-3q6-7 12 0v3M19 8v8m-4-4h8',
  'M3 4h18v13H9l-6 4zM7 10h10',
  'M4 3h16v18H4z M7 11l4 4 6-7'
];
function Icon({ i }: { i: number }) {
  return (
    <svg width='19' height='19' viewBox='0 0 24 24' fill='none' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' strokeLinejoin='round'>
      <path d={paths[i]} />
    </svg>
  );
}
export default function App() {
  const [testText, fill] = useState('');
  const [filter, setFilter] = useState('');
  const [page, go] = useState(0);
  const [runtime, setRuntime] = useState<RuntimeApp[]>([]);
  const [online, status] = useState(false);
  const [session, setSession] = useState<Session>();
  const token = session?.token ?? '';
  const active = useRef<Session | undefined>(undefined);
  function reset() {
    showMenu('');
    active.current = undefined;
    pending(false);
    fill('');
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
  useVisiblePoll(!!session, 30000, async () => {
    try {
      const result = await admin<{ remainingMs: number; runtime?: RuntimeApp[] }>(token, 'auth-session', '', { runtime: page < 2 });
      if (active.current !== session) return;
      status(true);
      if (result.runtime) setRuntime(result.runtime);
      clearTimeout(expiry.current);
      expiry.current = setTimeout(expire, result.remainingMs);
    } catch (e) {
      if (active.current !== session) return;
      if (e instanceof AdminError && e.status === 401) expire();
      else status(false);
    }
  });
  const [configScope, setConfigScope] = useState('');
  const [menu, showMenu] = useState<'' | '导航' | '账户与安全'>('');
  const [editingPassword, setEditingPassword] = useState(false);
  const [state, update] = useState<State>();
  const [busy, pending] = useState(false);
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
      const result = await admin(token, action, state.revision, body);

      if (active.current !== session) return;
      update(result);
      setRuntime(result.runtime);
      status(true);
      setEditingPassword(false);
      if (action === 'split') notify(`已拆分 ${result.movedCount} 个插件的配置`);
      else if (action === 'merge') notify(`已将 ${result.movedCount} 个插件的配置合并回主文件`);
      else notify(action === 'state' ? '已同步运行状态' : action === 'upload' ? '图片已入库' : '已保存');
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
  function navigate(i: number, status = '') {
    showMenu('');
    setFilter(status);
    if (page === i) window.scrollTo(0, 0);
    fill('');
    go(i);
  }
  if (!session || !state) {
    return (
      <Login
        message={error || notice}
        enter={(next, data) => {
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
  const failed = runtime.filter(a => a.status === 'failed');
  const links = (
    <div className='links'>
      {Object.entries(groups).map(([group, ids]) => (
        <section key={group}>
          <small>{group}</small>
          {ids.map(i => (
            <button key={i} onClick={() => navigate(i)} aria-current={page === i ? 'page' : undefined}>
              <Icon i={i} />
              {pages[i]}
            </button>
          ))}
        </section>
      ))}
    </div>
  );
  const feedback = (error || notice) && (
    <div className={'feedback row ' + (error ? 'failed' : 'ready')} role={error ? 'alert' : 'status'}>
      <div>{error || notice}</div>
      <button
        aria-label='关闭提示'
        onClick={() => {
          fail('');
          notify('');
        }}
      >
        ×
      </button>
    </div>
  );
  return (
    <ConsoleContext.Provider value={{ state, token, busy, save, feedback }}>
      <div className='shell'>
        <nav aria-label='控制台'>
          <div className='brand'>
            <img src='./assets/lemon.svg' width={32} height={32} alt='' />
            ALemonJS
          </div>
          {links}
          <button className='menu' onClick={() => showMenu('导航')}>
            ☰ 导航
          </button>
          <button className='account' onClick={() => showMenu('账户与安全')}>
            账户与安全
          </button>
          <small>
            <span className={online ? 'online' : 'warn'}>{online ? '● 服务在线' : '服务离线'}</span>　v{import.meta.env.FRAMEWORK_VERSION}
          </small>
        </nav>
        <main>
          <header className='row'>
            <h1>{pages[page]}</h1>
            <div className='actions'>
              <Theme />
              {!online && <span className='tag failed'>服务离线</span>}
              <button disabled={busy} onClick={() => save('state')}>
                ↻ 刷新
              </button>
            </div>
          </header>
          {feedback}
          {page === 0 && (
            <>
              <div className='stats'>
                {['运行应用', '异常应用', '启用指令', '图片素材'].map((title, i) => (
                  <button key={title} onClick={() => navigate([1, 1, 2, 4][i], ['ready', 'failed'][i])}>
                    <small>
                      <Icon i={[1, 7, 2, 4][i]} />
                      {title}
                    </small>
                    <strong>
                      {[runtime.filter(a => a.status === 'ready').length, failed.length, state.rules.filter(r => r.enabled).length, state.assets.length][i] ??
                        '—'}
                    </strong>
                  </button>
                ))}
              </div>
              <section className='card'>
                <div className='row'>
                  <h2>运行检查</h2>
                  <button onClick={() => navigate(1, failed.length ? 'failed' : '')}>{failed.length ? '查看异常 · ' + failed.length : '管理应用'} ↗</button>
                </div>
                <Performance compact />
                {failed.slice(0, 3).map(a => (
                  <p className='warn' key={a.name}>
                    {a.name} · {a.error?.message || '加载失败'}
                  </p>
                ))}
                {!failed.length && <p>{runtime.length ? '未发现应用加载失败' : '暂无运行记录'}</p>}
                {state.workflowError && <p className='warn'>{state.workflowError}</p>}
                <div className='row footer'>
                  <b>
                    自动化任务 · {state.workflows.filter(w => w.enabled).length} / {state.workflows.length} 启用
                  </b>
                  <button onClick={() => navigate(8)}>管理工作流 ↗</button>
                </div>
              </section>
              <section className='card'>
                <h2>快捷操作</h2>
                <div className='actions footer'>
                  {[10, 11, 3, 6, 7, 5].map(i => (
                    <button key={i} onClick={() => navigate(i)}>
                      <Icon i={i} />
                      {pages[i]}
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}
          {page === 1 && <Apps runtime={runtime} filter={filter} setFilter={setFilter} />}
          {page === 2 && (
            <Commands
              test={trigger => {
                navigate(6);
                fill(trigger);
              }}
            />
          )}
          {page === 3 && <Commands help key={state.revision} />}
          {page === 4 && (
            <section className='card'>
              <div className='row'>
                <h2>图片素材 · {state.assets.length}</h2>
                <Upload />
              </div>
              <p>PNG、JPEG、GIF、WebP，每张最多 5 MB。上传后可在指令与帮助菜单中复用。</p>
              {state.assets.length ? <Gallery /> : <p className='empty'>暂无素材，上传图片后可在这里预览。</p>}
            </section>
          )}
          {page === 6 && <Simulator initial={testText} />}
          {page === 7 && <Traces />}
          {page === 10 && <Performance />}
          {(page === 11 || page === 12) && <Market key={page} history={page === 12} />}
          {page >= 13 && <Social key={page} mode={['friends', 'groups', 'requests'][page - 13]} />}
          {page === 9 && <EventReplies />}
          {page === 8 && <Workflows />}
          {page === 5 && <Settings key={state.revision} scope={configScope} select={setConfigScope} />}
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
      {menu && (
        <Dialog title={menu} close={() => showMenu('')}>
          {menu === '导航' ? (
            links
          ) : (
            <div className='stack'>
              <p>
                {online ? '服务在线' : '服务离线'} · v{import.meta.env.FRAMEWORK_VERSION}
              </p>
              <button
                disabled={busy}
                onClick={() => {
                  showMenu('');
                  setEditingPassword(true);
                }}
              >
                {session.method === 'code' ? '设置固定密码' : '修改密码'}
              </button>
              <button
                className='danger'
                disabled={busy}
                onClick={() => {
                  void admin(token, 'auth-logout', '', {}).catch(() => fail('本页已退出，服务端注销未确认'));
                  reset();
                }}
              >
                退出管理
              </button>
            </div>
          )}
        </Dialog>
      )}
    </ConsoleContext.Provider>
  );
}

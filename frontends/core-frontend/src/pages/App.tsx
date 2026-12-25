import { Access, type Session } from './Access';
import Workflows from './Workflows';
import { Simulator, Traces } from './Debug';
import { useEffect, useRef, useState } from 'react';
import { getRuntimeOverview, type RuntimeApp } from '@/api/runtime';
import { admin, AdminError, type State } from '@/api/console';
import { ConsoleContext, Gallery, Upload } from './shared';
import Commands from './Commands';
import { Apps, Settings } from './Settings';

const pages = ['运行概览', '应用管理', '指令中心', '帮助菜单', '素材库', '框架配置', '模拟对话', '事件追踪', '自动化工作流'];
const paths = [
  'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  'M12 2 2 7l10 5 10-5z M2 12l10 5 10-5 M2 17l10 5 10-5',
  'M4 5l7 7-7 7 M13 19h7',
  'M3 4h6l3 2 3-2h6v15h-6l-3 2-3-2H3z M12 6v15',
  'M3 3h18v18H3z M3 17l6-6 4 4 3-3 5 5 M15 7h1v1h-1z',
  'M4 6h16 M4 12h16 M4 18h16 M9 3v6 M16 9v6 M8 15v6',
  'M4 4h16v13H9l-5 4z M8 9h8 M8 13h5',
  'M2 12h5l3-8 4 16 3-8h5',
  'M3 3h6v6H3z M15 15h6v6h-6z M9 6h9v9 M3 15h6v6H3z M6 9v6'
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
  const [page, go] = useState(0);
  const [runtime, setRuntime] = useState<RuntimeApp[]>([]);
  const [online, status] = useState(false);
  const [session, setSession] = useState<Session>();
  const token = session?.token ?? '';
  const active = useRef<Session | undefined>(undefined);
  function reset() {
    active.current = undefined;
    pending(false);
    fill('');
    setConfigScope('');
    notify('');
    update(undefined);
    setSession(undefined);
    fail('');
    prompt(false);
    go(0);
  }
  useEffect(() => {
    if (!session) return;
    let checking = false;
    let stopped = false;
    function expire() {
      if (stopped || active.current !== session) return;
      reset();
      notify('管理会话已结束，请重新登录');
    }
    let timer = setTimeout(expire, session.remainingMs);
    async function sync() {
      if (checking || document.hidden || stopped) return;
      checking = true;
      try {
        const { remainingMs } = await admin<{ remainingMs: number }>(token, 'auth-session', '', {});
        if (stopped || active.current !== session) return;
        clearTimeout(timer);
        timer = setTimeout(expire, remainingMs);
      } catch (e) {
        if (e instanceof AdminError && e.status === 401) expire();
      } finally {
        checking = false;
      }
    }
    const interval = setInterval(sync, 30000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', sync);
    return () => {
      stopped = true;
      clearTimeout(timer);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('focus', sync);
    };
  }, [session]);
  const [configScope, setConfigScope] = useState('');
  const [destination, target] = useState(0);
  const [login, prompt] = useState(false);
  const [state, update] = useState<State>();
  const [busy, pending] = useState(false);
  const [notice, notify] = useState('');
  const [error, fail] = useState('');
  async function overview() {
    try {
      const result = await getRuntimeOverview();
      status(true);
      setRuntime(result.apps);
    } catch {
      status(false);
    }
  }
  useEffect(() => {
    void overview();
    const timer = setInterval(overview, 10000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (notice) {
      const timer = setTimeout(() => notify(''), 3200);
      return () => clearTimeout(timer);
    }
  }, [notice]);
  async function save(action: string, body?: unknown) {
    pending(true);
    fail('');
    try {
      const result = await admin(token, action, state?.revision, body);

      if (active.current !== session) return;
      update(result);
      setRuntime(result.runtime);
      status(true);
      prompt(false);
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
          void overview();
        }
      } else void overview();
    } finally {
      if (active.current === session) pending(false);
    }
  }
  function navigate(i: number) {
    if (i > 1 && !state) {
      target(i);
      prompt(true);
    } else {
      fill('');
      go(i);
    }
  }
  const ready = runtime.filter(a => a.status === 'ready').length;
  return (
    <ConsoleContext.Provider value={{ state: state!, token, busy, save }}>
      <div className='shell'>
        <nav>
          <div className='brand'>
            <img src='./assets/lemon.svg' width={34} height={34} alt='' />
            ALemonJS
          </div>
          <small>CONSOLE　v{import.meta.env.FRAMEWORK_VERSION}</small>
          <div className='links'>
            {pages.map((p, i) => (
              <button key={p} onClick={() => navigate(i)} className={page === i ? 'active' : ''}>
                <Icon i={i} />
                {p}
              </button>
            ))}
          </div>
        </nav>
        <main>
          <header className='row'>
            <div>
              <small>ALemonJS　/　Console</small>
              <h1>{pages[page]}</h1>
            </div>
            <div className='actions'>
              <span className={'tag ' + (online ? 'ready' : 'failed')}>{online ? '● 服务在线' : '服务离线'}</span>
              <button disabled={busy} onClick={() => (state ? save('state') : overview())}>
                刷新
              </button>
              {session && session.method !== 'token' && (
                <button disabled={busy} onClick={() => prompt(true)}>
                  {session.method === 'code' ? '临时访问 · 设置密码' : '修改密码'}
                </button>
              )}
              <button
                disabled={busy}
                onClick={() => {
                  if (state) {
                    void admin(token, 'auth-logout', '', {}).catch(() => fail('本页已退出，服务端注销未确认'));
                    reset();
                  } else {
                    target(page);
                    prompt(true);
                  }
                }}
              >
                {state ? '退出管理' : '管理登录'}
              </button>
            </div>
          </header>
          {page === 0 && (
            <>
              <div className='stats'>
                {['运行应用', '异常应用', '已启用自定义指令', '图片素材'].map((title, i) => (
                  <button key={title} onClick={() => navigate([1, 1, 2, 4][i])}>
                    <small>{title} ↗</small>
                    <strong>
                      {[ready, runtime.filter(a => a.status === 'failed').length, state?.rules.filter(r => r.enabled).length, state?.assets.length][i] ?? '—'}
                    </strong>
                  </button>
                ))}
              </div>
              {!state && (
                <section className='welcome row'>
                  <div>
                    <h2>管理你的机器人</h2>
                    <p>登录后可编辑配置、发布图文指令和定制帮助菜单。</p>
                  </div>
                  <button
                    className='primary'
                    onClick={() => {
                      target(0);
                      prompt(true);
                    }}
                  >
                    进入管理 →
                  </button>
                </section>
              )}
            </>
          )}
          {page < 2 && <Apps runtime={runtime} />}
          {page === 2 && (
            <Commands
              test={trigger => {
                fill(trigger);
                go(6);
              }}
            />
          )}
          {page === 3 && <Commands help key={state?.revision} />}
          {page === 4 && (
            <section className='card'>
              <div className='row'>
                <h2>图片素材 · {state?.assets.length}</h2>
                <Upload />
              </div>
              <p>PNG、JPEG、GIF、WebP，每张最多 5 MB。上传后可在指令与帮助菜单中复用。</p>
              <Gallery />
            </section>
          )}
          {page === 6 && <Simulator initial={testText} />}
          {page === 7 && <Traces />}
          {page === 8 && <Workflows />}
          {page === 5 && <Settings key={state?.revision} scope={configScope} select={setConfigScope} />}
        </main>
      </div>
      {login && (
        <Access
          session={session}
          close={() => prompt(false)}
          enter={(next, data) => {
            active.current = next;
            setSession(next);
            update(data);
            setRuntime(data.runtime);
            status(true);
            fail('');
            prompt(false);
            go(destination);
            if (next.method === 'code') notify('已临时登录，可在右上角设置固定密码');
          }}
          changed={() => {
            reset();
            target(0);
            notify('密码已保存，请重新登录');
            prompt(true);
          }}
          key={session?.method ?? 'login'}
        />
      )}
      {(error || notice) && (
        <button
          className={'toast ' + (error ? 'bad' : '')}
          role='status'
          onClick={() => {
            fail('');
            notify('');
          }}
        >
          {error || notice}　×
        </button>
      )}
    </ConsoleContext.Provider>
  );
}

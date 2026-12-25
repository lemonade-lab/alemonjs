import { useVisiblePoll } from './useVisiblePoll';
import { useEffect, useRef, useState } from 'preact/hooks';
import { admin, type MessageTrace, type TestReply } from '@/api/console';
import { Picture, useConsole } from './shared';
import './debug.scss';

type Trace = MessageTrace & { summary: string };
type TraceList = { until: number; traces: Trace[] };
type Turn = { text: string; messages: TestReply[][]; trace: Trace; skipped: string[]; session: string };
const time = (n: number) => new Date(n).toLocaleTimeString('zh-CN', { hour12: false });
const stages: Record<string, string> = { route: '路由处理', middleware: '中间件', response: '响应处理' };
function Timeline({ trace }: { trace: Trace }) {
  return (
    <section className='card timeline'>
      <div className='row'>
        <h2>处理过程</h2>
        <small>{trace.duration} ms</small>
      </div>
      <p>
        {trace.platform} · {trace.scope} · {time(trace.time)} · {trace.mode === 'test' ? '模拟' : '运行时'}
      </p>
      <p className={'diagnosis ' + (trace.delivered ? 'good' : '')}>{trace.summary}</p>
      <small>消息 ID　{trace.messageId || '未提供'}</small>
      <ol>
        {trace.steps.map((s, i) => (
          <li key={i} className={s.kind}>
            <div className='row'>
              <b>
                {stages[s.stage] ?? s.stage} {s.app && <span>{s.app}</span>}
              </b>
              <small>+{s.at} ms</small>
            </div>
            <p>{s.detail}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
function Failure({ message }: { message: string }) {
  return message ? (
    <p className='warn' role='alert'>
      {message}
    </p>
  ) : null;
}
export function Simulator({ initial }: { initial: string }) {
  const { state, token } = useConsole();
  const [text, input] = useState(initial);
  const [identity, set] = useState({
    platform: 'qq-bot',
    botId: 'bot-1',
    userId: '10001',
    userName: '小柠檬',
    channelId: '20001',
    scope: 'group',
    mention: false,
    execute: false
  });
  const [pending, wait] = useState(false);
  const [error, fail] = useState('');
  const [history, update] = useState<Turn[]>([]);
  const [trace, inspect] = useState<Trace>();
  const bottom = useRef<HTMLDivElement>(null);
  const chat = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (chat.current) chat.current.scrollTop = bottom.current?.offsetTop ?? 0;
  }, [history]);
  async function send() {
    if (!text.trim() || pending) return;
    wait(true);
    fail('');
    try {
      const result = await admin<Turn>(token, 'simulate', '', { text, ...identity, session: history[history.length - 1]?.session });
      update([...history.slice(-19), { ...result, text }]);
      inspect(result.trace);
      input('');
    } catch (e) {
      fail(e instanceof Error ? e.message : '模拟失败');
    } finally {
      wait(false);
    }
  }
  const names = { platform: '平台', botId: '机器人 ID', userId: '用户 ID', userName: '昵称', channelId: '群或频道 ID' };
  return (
    <>
      <section className='card sim'>
        <div className='row'>
          <h2>模拟身份</h2>
          <small>沿用配置中的主人账号和访问规则</small>
        </div>
        <div className='fieldgrid'>
          <label>
            会话
            <select value={identity.scope} onChange={e => set({ ...identity, scope: e.currentTarget.value })}>
              <option value='group'>群聊</option>
              <option value='channel'>频道</option>
              <option value='private'>私聊</option>
            </select>
          </label>
          {(Object.keys(names) as (keyof typeof names)[]).map(k => (
            <label key={k}>
              {names[k]}
              <input
                disabled={identity.scope === 'private' && k === 'channelId'}
                value={identity[k]}
                onInput={e => set({ ...identity, [k]: e.currentTarget.value })}
              />
            </label>
          ))}
        </div>
        <label>
          <input type='checkbox' checked={identity.mention} onInput={e => set({ ...identity, mention: e.currentTarget.checked })} /> 已 @机器人
        </label>
        {state.testPlugins.length > 0 && (
          <label className='warn'>
            <input type='checkbox' checked={identity.execute} onInput={e => set({ ...identity, execute: e.currentTarget.checked })} /> 执行业务处理器（
            {state.testPlugins.join('、')}），可能写入数据库或调用外部服务
          </label>
        )}
        <p>
          平台发送由测试环境接管，自定义回复使用插件示例值。{identity.execute ? '仅执行服务端允许的插件。' : '插件仅检查路由与权限，不运行其业务处理器。'}
          文件处理器和订阅请结合运行时追踪排查。
        </p>
      </section>
      <div className='debugGrid'>
        <section className='card conversation'>
          <div className='row'>
            <h2>测试会话</h2>
            <button
              disabled={pending}
              onClick={() => {
                update([]);
                inspect(undefined);
                fail('');
              }}
            >
              新会话
            </button>
          </div>
          <div className='chat' ref={chat}>
            {!history.length && (
              <div className='empty'>
                输入指令或点击下方快捷指令
                <br />
                消息不会发送到真实平台
              </div>
            )}
            {history.map(turn => (
              <div key={turn.trace.id} className='turn'>
                <div className='bubble mine'>{turn.text}</div>
                {turn.messages.map((parts, i) => (
                  <div key={i} className='bubble'>
                    {parts.map((part, j) =>
                      part.type === 'asset' ? (
                        <Picture key={j} id={part.value} />
                      ) : part.type === 'image' ? (
                        <img key={j} alt='模拟图片回复' src={part.value} />
                      ) : (
                        <span key={j}>{part.value}</span>
                      )
                    )}
                  </div>
                ))}
                <button className={turn.trace.id === trace?.id ? 'selected' : ''} onClick={() => inspect(turn.trace)}>
                  {turn.trace.summary}　↗
                </button>
                {!!turn.skipped.length && <p>未运行文件处理器：{turn.skipped.join('、')}</p>}
              </div>
            ))}
            <div ref={bottom} />
          </div>
          <div className='actions suggest'>
            {[...new Set([...state.rules.map(r => r.trigger), ...state.commands.filter(c => c.kind !== '正则').map(c => c.trigger)])].slice(0, 8).map(s => (
              <button key={s} onClick={() => input(s)}>
                {s}
              </button>
            ))}
          </div>
          <form
            onSubmit={e => {
              e.preventDefault();
              void send();
            }}
          >
            <input
              aria-label='测试消息'
              placeholder='输入测试消息，如 /帮助'
              value={text}
              maxLength={2000}
              disabled={pending}
              onInput={e => input(e.currentTarget.value)}
            />
            <button className='primary' disabled={pending || !text.trim()}>
              {pending ? '处理中…' : '发送测试'}
            </button>
          </form>
          <Failure message={error} />
        </section>
        {trace ? (
          <Timeline trace={trace} />
        ) : (
          <section className='card'>
            <h2>处理过程</h2>
            <p className='empty'>发送测试后，在此查看各阶段的匹配结果、耗时和未回复原因。</p>
          </section>
        )}
      </div>
    </>
  );
}
export function Traces() {
  const { token } = useConsole();
  const [data, set] = useState<TraceList>({ until: 0, traces: [] });
  const [selected, select] = useState('');
  const [query, search] = useState('');
  const [silent, filter] = useState(false);
  const [error, fail] = useState('');
  const [busy, pending] = useState(false);
  const seq = useRef(0);
  async function load(action = 'list') {
    const version = ++seq.current;
    if (action !== 'list') pending(true);
    try {
      const result = await admin<TraceList>(token, 'traces', '', { action });
      if (version === seq.current) {
        set(result);
        fail('');
      }
    } catch (e) {
      if (version === seq.current) fail(e instanceof Error ? e.message : '读取失败');
    } finally {
      if (action !== 'list') pending(false);
    }
  }
  useEffect(() => {
    void load();
  }, [token]);
  const active = data.until > Date.now();
  useVisiblePoll(active && !busy, 5000, () => load());
  const traces = data.traces.filter(
    t => (!silent || !t.delivered) && [t.messageId, t.platform, t.summary, ...t.steps.map(s => s.app)].join(' ').toLowerCase().includes(query.toLowerCase())
  );
  const current = traces.find(t => t.id === selected) ?? traces[0];
  return (
    <>
      <section className='card'>
        <div className='row'>
          <h2>{active ? '正在追踪 · ' + time(data.until) + ' 结束' : '运行时追踪已关闭'}</h2>
          <div className='actions'>
            <button disabled={busy} onClick={() => load()}>
              刷新记录
            </button>
            <button disabled={busy || !data.traces.length} onClick={() => load('clear')}>
              清空记录
            </button>
            <button className='primary' disabled={busy} onClick={() => load(active ? 'stop' : 'start')}>
              {active ? '停止追踪' : '开启 10 分钟'}
            </button>
          </div>
        </div>
        <p>仅记录当前进程的群聊、私聊和成员进退事件。保留最近 10 分钟内最多 100 条，包含平台、消息 ID、应用和匹配结果，不记录消息正文。模拟会话独立显示。</p>
        <Failure message={error} />
      </section>
      <div className='debugGrid'>
        <section className='card'>
          <div className='row'>
            <input type='search' placeholder='消息 ID、平台、应用或原因' value={query} onInput={e => search(e.currentTarget.value)} />
            <label>
              <input type='checkbox' checked={silent} onInput={e => filter(e.currentTarget.checked)} /> 仅未回复
            </label>
          </div>
          {!traces.length && <p className='empty'>{active ? '等待匹配的消息…' : '暂无匹配记录'}</p>}
          <div className='events'>
            {traces.map(t => (
              <button className={current?.id === t.id ? 'selected' : ''} key={t.id} onClick={() => select(t.id)}>
                <small>
                  {time(t.time)}　{t.platform} · {t.scope}　{t.duration} ms
                </small>
                <b>{t.summary}</b>
                <small>{t.messageId}</small>
              </button>
            ))}
          </div>
        </section>
        {current && <Timeline trace={current} />}
      </div>
    </>
  );
}

import { memberCard } from './Designer';
import { resolveAPIUrl } from '@/api/runtime';
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  admin,
  type Predicate,
  type FlowSample,
  type Condition,
  type Operation,
  type Workflow,
  type Destination,
  type FlowReport,
  type Trigger
} from '@/api/console';
import { FlowMessage, ResultSample, type DraftData } from './FlowMessage';
import { Dialog, Picture, Gallery, Upload, useConsole } from './shared';
import './workflow.scss';

const triggerNames = { message: '消息触发', timer: '定时触发', join: '成员入群', leave: '成员退群', webhook: 'Webhook' };
const fields = {
  guildId: '群组 ID',
  text: '消息正文',
  userName: '昵称',
  userId: '用户 ID',
  master: '机器人主人',
  mention: '提及机器人',
  targetId: '目标 ID',
  scope: '会话类型',
  platform: '平台',
  botId: '机器人 ID',
  result: '插件结果',
  time: '时间 HH:mm',
  trigger: '触发方式'
};
const operators = { eq: '等于', ne: '不等于', contains: '包含', prefix: '开头为', gt: '数字大于', lt: '数字小于' };
const rooms = { group: '群聊', channel: '频道', c2c: '单聊', direct: '频道私信' };
const weekdays = [1, 2, 3, 4, 5, 6, 0];
const blank: Destination = { scope: 'group', targetId: '', botId: '', platform: 'qq-bot' };
const message: Trigger = { kind: 'message', text: '/问候', match: 'exact' };
const clock: Trigger = { kind: 'timer', at: '09:00', days: weekdays, target: blank };
const send = (text = ''): Operation => ({ kind: 'send', text });
const condition = (): Condition => ({
  kind: 'if',
  field: 'mention',
  operator: 'eq',
  value: 'true',
  yes: [send('你好，{{userName}}！')],
  no: [send('大家好，欢迎来到这里。')]
});
function draft(timer = false): Workflow {
  return {
    id: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
    name: timer ? '每日提醒' : '消息问候',
    enabled: false,
    trigger: timer ? clock : message,
    steps: timer ? [send('早上好，新的一天开始了！')] : [condition()]
  };
}
function memberDraft(leave = false): Workflow {
  return {
    ...draft(),
    name: leave ? '退群告别' : '入群欢迎',
    trigger: { kind: leave ? 'leave' : 'join' },
    steps: [
      {
        kind: 'send',
        blocks: [
          { type: 'text', text: leave ? '再见，{{userName}}！' : '欢迎 {{userName}} 加入我们！' },
          { type: 'canvas', canvas: memberCard(leave) }
        ]
      }
    ]
  };
}
function sample(w: Workflow): FlowSample {
  const now = new Date();
  const date = new Date(+now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return {
    ...blank,
    body: JSON.stringify({ text: '构建完成', status: 'ok' }, null, 2),
    userId: '10001',
    userName: '小柠檬',
    botId: 'bot-1',
    targetId: '20001',
    mention: w.trigger.kind === 'message',
    text: w.trigger.kind === 'message' ? w.trigger.text : '',
    date: date + 'T' + (w.trigger.kind === 'timer' ? w.trigger.at : '09:00')
  };
}
function Target({ value: v, set }: { value: Destination; set: (v: Destination) => void }) {
  return (
    <div className='wfFields'>
      <label>
        会话
        <select value={v.scope} onChange={e => set({ ...v, scope: e.currentTarget.value as Destination['scope'] })}>
          {Object.entries(rooms).map(([k, t]) => (
            <option key={k} value={k}>
              {t}
            </option>
          ))}
        </select>
      </label>
      {(['platform', 'botId', 'targetId'] as const).map(k => (
        <label key={k}>
          {fields[k]}
          <input placeholder='必填' value={v[k]} onInput={e => set({ ...v, [k]: e.currentTarget.value })} />
        </label>
      ))}
    </div>
  );
}
function Endpoint({ id }: { id: string }) {
  const { state, token, save } = useConsole();
  const [secret, set] = useState('');
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const exists = !!secret || state.configuredHooks?.includes(id);
  async function rotate() {
    if (exists && !confirm('更新令牌后，原调用方将无法再使用旧令牌。继续更新？')) return;
    wait(true);
    fail('');
    try {
      set((await admin<{ secret: string }>(token, 'rotate-hook', state.revision, { id })).secret);
      await save('state', undefined);
    } catch (e) {
      fail(e instanceof Error ? e.message : '生成失败');
    } finally {
      wait(false);
    }
  }
  return (
    <div className='wfHook'>
      <label>
        POST · JSON 请求地址
        <input readOnly onFocus={e => e.currentTarget.select()} value={resolveAPIUrl('api/console/hooks/' + id)} />
      </label>
      <button onClick={rotate} disabled={busy}>
        {exists ? '更新独立令牌' : '生成独立令牌'}
      </button>
      {secret && (
        <label>
          Authorization 请求头 · 仅本次显示
          <input readOnly onFocus={e => e.currentTarget.select()} value={'Bearer ' + secret} />
        </label>
      )}
      {error && <small className='warn'>{error}</small>}
    </div>
  );
}
function Start({ value: t, set }: { value: Trigger; set: (v: Trigger) => void }) {
  const { state } = useConsole();
  return (
    <section className='wfNode wfStart'>
      <div className='row'>
        <strong>触发器</strong>
        <div className='actions'>
          <button className={t.kind === 'message' ? 'selected' : ''} onClick={() => t.kind !== 'message' && set(message)}>
            消息触发
          </button>
          {(['join', 'leave', 'webhook'] as const).map(k => (
            <button
              key={k}
              className={t.kind === k ? 'selected' : ''}
              onClick={() => t.kind !== k && set(k === 'webhook' ? { kind: k, target: blank } : { kind: k })}
            >
              {triggerNames[k]}
            </button>
          ))}
          <button className={t.kind === 'timer' ? 'selected' : ''} onClick={() => t.kind !== 'timer' && set(clock)}>
            定时触发
          </button>
        </div>
      </div>
      {t.kind === 'message' ? (
        <div className='wfMatch'>
          <select aria-label='匹配方式' value={t.match} onChange={e => set({ ...t, match: e.currentTarget.value as typeof t.match })}>
            <option value='exact'>完全等于</option>
            <option value='prefix'>开头为</option>
            <option value='contains'>包含</option>
          </select>
          <input aria-label='触发词' value={t.text} placeholder='消息触发词' onInput={e => set({ ...t, text: e.currentTarget.value })} />
        </div>
      ) : t.kind === 'webhook' ? (
        <>
          <Target value={t.target} set={target => set({ ...t, target })} />
          <small>保存后生成独立令牌。仅接收扁平 JSON，对外发送目标固定。</small>
        </>
      ) : t.kind !== 'timer' ? (
        <>
          <p>跟随事件所在群或频道发送。未指定范围时对所有允许的群生效，可用条件判断限制群组或平台。</p>
          <label>
            无发送目标时的默认频道 ID
            <input placeholder='仅用于缺少频道 ID 的成员事件' value={t.channelId ?? ''} onInput={e => set({ ...t, channelId: e.currentTarget.value })} />
          </label>
        </>
      ) : (
        <>
          <div className='actions'>
            <input type='time' aria-label='执行时间' value={t.at} onInput={e => set({ ...t, at: e.currentTarget.value })} />
            <small>服务器时区 · {state.timezone}</small>
          </div>
          <div className='actions'>
            {weekdays.map(n => (
              <button
                key={n}
                aria-pressed={t.days.includes(n)}
                className={t.days.includes(n) ? 'selected' : ''}
                onClick={() => set({ ...t, days: t.days.includes(n) ? t.days.filter(x => x !== n) : [...t.days, n] })}
              >
                周{'日一二三四五六'[n]}
              </button>
            ))}
          </div>
          <Target value={t.target} set={target => set({ ...t, target })} />
          <small>主动发送需要平台支持。启用前请核对机器人与目标 ID。</small>
        </>
      )}
    </section>
  );
}
type Node = Operation | Condition;
const initialRule: Predicate = { field: 'userId', operator: 'eq', value: '' };
type RuleGroup = { mode: 'all' | 'any'; rules: Predicate[] };
function Tests({ group, set }: { group: RuleGroup; set: (g: RuleGroup) => void }) {
  return (
    <div className='wfTests'>
      <div className='actions'>
        <select aria-label='条件关系' value={group.mode} onChange={e => set({ ...group, mode: e.currentTarget.value as RuleGroup['mode'] })}>
          <option value='all'>全部满足</option>
          <option value='any'>任一满足</option>
        </select>
        <button disabled={group.rules.length >= 8} onClick={() => set({ ...group, rules: [...group.rules, initialRule] })}>
          ＋ 添加条件
        </button>
      </div>
      {group.rules.map((r, i) => {
        const patch = (v: Partial<Predicate>) => set({ ...group, rules: group.rules.map((o, j) => (j === i ? { ...o, ...v } : o)) });
        const dynamic = r.field.includes('.');
        return (
          <div className='wfCompare' key={i}>
            <select
              aria-label='判断字段'
              value={dynamic ? r.field.split('.')[0] + '.' : r.field}
              onChange={e => patch({ field: e.currentTarget.value as Predicate['field'] })}
            >
              {Object.entries({ ...fields, 'payload.': 'Webhook 字段', 'result.': '结果字段' }).map(([k, t]) => (
                <option key={k} value={k}>
                  {t}
                </option>
              ))}
            </select>
            <select aria-label='判断方式' value={r.operator} onChange={e => patch({ operator: e.currentTarget.value as Predicate['operator'] })}>
              {Object.entries(operators).map(([k, t]) => (
                <option key={k} value={k}>
                  {t}
                </option>
              ))}
            </select>
            <input aria-label='比较值' value={r.value} placeholder='比较值' onInput={e => patch({ value: e.currentTarget.value })} />
            <button title='移除条件' disabled={group.rules.length === 1} onClick={() => set({ ...group, rules: group.rules.filter((_, j) => j !== i) })}>
              ×
            </button>
            {dynamic && (
              <input
                className='wfKey'
                placeholder='字段名，如 status'
                aria-label='字段名'
                value={r.field.split('.')[1]}
                onInput={e => patch({ field: (r.field.split('.')[0] + '.' + e.currentTarget.value) as Predicate['field'] })}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
function Branches({ s, patch, data }: { s: Condition; patch: (s: Condition) => void; data: DraftData }) {
  const branches = s.branches ?? [];
  const first = { field: s.field, operator: s.operator, value: s.value };
  return (
    <>
      <small>按顺序判断，执行首个匹配的分支，随后继续主流程。</small>
      <Tests
        group={{ mode: s.mode ?? 'all', rules: [first, ...(s.extra ?? [])] }}
        set={v => patch({ ...s, ...v.rules[0], mode: v.mode, extra: v.rules.slice(1) })}
      />
      <div className={'wfFork ' + (branches.length ? 'multi' : '')}>
        <div>
          <b>满足</b>
          <Actions data={data} branch items={s.yes} set={ops => patch({ ...s, yes: ops as Operation[] })} />
        </div>
        {branches.map((b, i) => {
          const edit = (v: Partial<typeof b>) => patch({ ...s, branches: branches.map((x, j) => (i === j ? { ...x, ...v } : x)) });
          return (
            <div key={i}>
              <div className='row'>
                <b>否则如果 · 分支 {i + 2}</b>
                <button onClick={() => patch({ ...s, branches: branches.filter((_, j) => i !== j) })}>删除分支</button>
              </div>
              <Tests group={b} set={edit} />
              <Actions data={data} branch items={b.then} set={ops => edit({ then: ops as Operation[] })} />
            </div>
          );
        })}
        <div>
          <b>{branches.length ? '默认分支' : '不满足'}</b>
          <Actions data={data} branch items={s.no} set={ops => patch({ ...s, no: ops as Operation[] })} />
        </div>
      </div>
      <button disabled={branches.length >= 6} onClick={() => patch({ ...s, branches: [...branches, { mode: 'all', rules: [initialRule], then: [send()] }] })}>
        ＋ 否则如果
      </button>
    </>
  );
}
function Actions({ items, set, data, branch = false }: { data: DraftData; items: Node[]; set: (nodes: Node[]) => void; branch?: boolean }) {
  const { state } = useConsole();
  const timer = data.trigger !== 'message';
  const actions = state.actions.filter(a => !timer || !a.id.startsWith('plugin:'));
  const move = (i: number, j: number) => {
    const next = [...items];
    next.splice(j, 0, ...next.splice(i, 1));
    set(next);
  };
  return (
    <>
      {items.map((s, i) => {
        const context = {
          ...data,
          previous: [
            ...data.previous,
            ...items
              .slice(0, i)
              .flatMap(n => (n.kind === 'if' ? [...n.yes, ...(n.branches ?? []).flatMap(b => b.then), ...n.no] : [n]))
              .flatMap(n => (n.kind === 'call' ? [n.action] : []))
          ]
        };
        const patch = (node: Node) => set(items.map((n, j) => (j === i ? node : n)));
        const action = s.kind === 'call' ? actions.find(a => a.id === s.action) : undefined;
        return (
          <section key={i} className={'wfNode wf-' + s.kind}>
            <div className='row'>
              <strong>{s.kind === 'delay' ? '延时执行' : s.kind === 'if' ? '条件判断' : s.kind === 'send' ? '发送消息' : '调用插件'}</strong>
              <div className='actions'>
                <button title='上移' disabled={!i} onClick={() => move(i, i - 1)}>
                  ↑
                </button>
                <button title='下移' disabled={i === items.length - 1} onClick={() => move(i, i + 1)}>
                  ↓
                </button>
                <button title='移除节点' onClick={() => set(items.filter((_, j) => i !== j))}>
                  ×
                </button>
              </div>
            </div>
            {s.kind === 'if' ? (
              <Branches s={s} patch={patch} data={context} />
            ) : s.kind === 'delay' ? (
              <label>
                等待秒数 · 1 至 3600
                <input type='number' min={1} max={3600} value={s.seconds || ''} onInput={e => patch({ ...s, seconds: Number(e.currentTarget.value) })} />
              </label>
            ) : s.kind === 'send' ? (
              <FlowMessage node={s} apply={patch} context={context} />
            ) : (
              <>
                <select aria-label='插件动作' value={s.action} onChange={e => patch({ ...s, action: e.currentTarget.value })}>
                  {!action && <option value={s.action}>{s.action ? s.action + ' · 不可用' : '选择插件动作'}</option>}
                  {actions.map(a => (
                    <option value={a.id} key={a.id}>
                      {a.app} · {a.title}
                    </option>
                  ))}
                </select>
                {!s.action.startsWith('plugin:') && (
                  <input
                    aria-label='动作参数'
                    value={s.input}
                    placeholder='输入参数，可用模板变量'
                    onInput={e => patch({ ...s, input: e.currentTarget.value })}
                  />
                )}
                <small>{action ? '示例返回 · ' + action.example : '请先加载声明 consoleActions 的插件'}</small>
              </>
            )}
          </section>
        );
      })}
      <div className='actions wfAdd'>
        {!branch && <button onClick={() => set([...items, condition()])}>＋ 条件判断</button>}
        <button onClick={() => set([...items, { kind: 'delay', seconds: 5 }])}>＋ 延时</button>
        <button onClick={() => set([...items, { kind: 'call', action: actions[0]?.id ?? '', input: '' }])}>＋ 调用插件</button>
        <button onClick={() => set([...items, send()])}>＋ 发送消息</button>
      </div>
    </>
  );
}
const status = { waiting: '等待中', success: '运行完成', failed: '运行失败', skipped: '未触发' };
function PreviewImage({ png, filename }: { png: string; filename: string }) {
  const [open, show] = useState(false);
  const url = 'data:image/png;base64,' + png;
  return (
    <>
      <button className='wfZoom' title='放大预览' onClick={() => show(true)}>
        <img src={url} alt='工作流设计图预览' />
      </button>
      {open && (
        <Dialog title='图文消息 · 设计图' close={() => show(false)}>
          <img style={{ display: 'block', maxWidth: '100%', margin: '16px auto' }} alt='设计图大图' src={url} />
          <a href={url} download={filename}>
            下载 PNG ↓
          </a>
        </Dialog>
      )}
    </>
  );
}
function Result({ report: r }: { report: FlowReport }) {
  return (
    <div className='wfResult'>
      <b>{status[r.status]}</b>
      {r.steps.map((s, i) => (
        <div className={'wfStep ' + s.status} key={i}>
          <div className='row'>
            <strong>
              {i + 1} · {s.title}
            </strong>
            <small>{s.ms} ms</small>
          </div>
          <p>{s.detail}</p>
          {s.parts && (
            <div className='wfBubble'>
              {s.parts.map((part, j) =>
                part.type === 'canvas' ? (
                  <div key={j}>
                    <PreviewImage png={part.value} filename={'workflow-' + (i + 1) + '-' + (j + 1) + '.png'} />
                    {part.clipped && <small className='warn'>文字超出图层，请调整字号或高度。</small>}
                  </div>
                ) : part.type === 'image' ? (
                  <Picture key={j} id={part.value} />
                ) : (
                  <span key={j}>{part.type === 'mention' ? '@' + part.value : part.value}</span>
                )
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
export default function Workflows() {
  const { state, token, busy, save } = useConsole();
  const list = state.workflows;
  const [w, edit] = useState(() => list[0] ?? draft());
  const [input, fill] = useState(() => sample(w));
  const [examples, mock] = useState<Record<string, string>>({});
  const used = state.actions.filter(a =>
    w.steps
      .flatMap(s => (s.kind === 'if' ? [...s.yes, ...(s.branches ?? []).flatMap(b => b.then), ...s.no] : [s]))
      .some(n => n.kind === 'call' && n.action === a.id)
  );
  const [result, show] = useState<FlowReport>();
  const [runs, history] = useState<FlowReport[]>();
  const [error, fail] = useState('');
  const [loading, wait] = useState(false);
  const [dirty, mark] = useState(false);
  const [revision, base] = useState(state.revision);
  const saved = list.find(f => f.id === w.id);
  const change = (patch: Partial<Workflow>) => {
    edit({ ...w, ...patch });
    mark(true);
    show(undefined);
    fail('');
  };
  function select(next: Workflow, force = false) {
    if (!force && dirty && !confirm('放弃未保存的修改？')) return;
    edit(next);
    mock({});
    fill(sample(next));
    show(undefined);
    mark(false);
    fail('');
    history(undefined);
    base(state.revision);
  }
  async function persist(remove = false) {
    if (revision !== state.revision) {
      fail('配置已更新，请重新选择任务后编辑');
      return;
    }
    if (remove && !confirm('删除工作流「' + w.name + '」？')) return;
    const next = remove ? list.filter(x => x.id !== w.id) : saved ? list.map(x => (x.id === w.id ? w : x)) : [...list, w];
    const updated = await save('workflows', next);
    if (updated) {
      select(updated.workflows.find(x => x.id === w.id) ?? updated.workflows[0] ?? draft(), true);
      base(updated.revision);
    }
  }
  const generation = useRef(0);
  useEffect(() => {
    const id = ++generation.current;
    if (runs || !['join', 'leave'].includes(w.trigger.kind)) return;
    const timer = setTimeout(() => {
      void admin<FlowReport>(token, 'flow-preview', '', { flow: w, sample: input, examples })
        .then(value => {
          if (id === generation.current) {
            show(value);
            fail('');
          }
        })
        .catch(e => {
          if (id === generation.current) fail(e.message);
        });
    }, 320);
    return () => {
      clearTimeout(timer);
      generation.current++;
    };
  }, [input, w, examples, token, runs]);
  async function run(realHistory = false) {
    fail('');
    show(undefined);
    wait(true);
    try {
      if (realHistory) history((await admin<FlowReport[]>(token, 'flow-history', '', {})).filter(r => r.id === w.id));
      else {
        history(undefined);
        show(await admin<FlowReport>(token, 'flow-preview', '', { flow: w, sample: input, examples }));
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : '读取失败');
    } finally {
      wait(false);
    }
  }
  if (state.workflowError) return <p className='warn'>{state.workflowError}</p>;
  return (
    <div className='wf'>
      <section className='card'>
        <div className='row'>
          <div>
            <h2>任务列表</h2>
            <small>
              {list.filter(x => x.enabled).length} 个运行中 · {list.length} 个已保存
            </small>
          </div>
          <div className='actions'>
            <button onClick={() => select(memberDraft())}>＋ 入群欢迎</button>
            <button onClick={() => select(memberDraft(true))}>＋ 退群告别</button>
            <button
              onClick={() => select({ ...draft(), name: 'Webhook 通知', trigger: { kind: 'webhook', target: blank }, steps: [send('{{payload.text}}')] })}
            >
              ＋ Webhook
            </button>
            <button onClick={() => select(draft())}>＋ 消息任务</button>
            <button onClick={() => select(draft(true))}>＋ 定时任务</button>
          </div>
        </div>
        {!!list.length && (
          <div className='actions wfList'>
            {list.map(x => (
              <button key={x.id} className={x.id === w.id ? 'selected' : ''} onClick={() => select(x)}>
                {x.enabled ? '●' : '○'} {x.name} ·{' '}
                {x.trigger.kind === 'timer' ? x.trigger.at : x.trigger.kind === 'message' ? x.trigger.text : triggerNames[x.trigger.kind]}
              </button>
            ))}
          </div>
        )}
      </section>
      <div className='wfBody'>
        <div>
          <div className='wfBar row'>
            <input aria-label='任务名称' maxLength={60} value={w.name} onInput={e => change({ name: e.currentTarget.value })} />
            <div className='actions'>
              <label>
                <input type='checkbox' checked={w.enabled} onInput={e => change({ enabled: e.currentTarget.checked })} /> 启用
              </label>
              {saved && (
                <button className='danger' onClick={() => persist(true)} disabled={busy}>
                  删除
                </button>
              )}
              <button className='primary' onClick={() => persist()} disabled={busy || loading}>
                {w.enabled ? '保存并启用' : '保存任务'}
              </button>
            </div>
          </div>
          <div className='wfBoard'>
            <Start
              value={w.trigger}
              set={trigger => {
                change({ trigger });
                if (trigger.kind === 'timer') fill({ ...input, date: input.date.slice(0, 10) + 'T' + trigger.at });
                else if (trigger.kind === 'message') fill({ ...input, text: trigger.text });
                else fill({ ...input, mention: false, text: '' });
              }}
            />
            {w.trigger.kind === 'webhook' && saved?.trigger.kind === 'webhook' && <Endpoint key={w.id} id={w.id} />}
            <Actions
              data={{
                trigger: w.trigger.kind,
                timer: ['timer', 'webhook'].includes(w.trigger.kind),
                previous: [],
                examples,
                input: w.trigger.kind === 'timer' || w.trigger.kind === 'webhook' ? { ...input, ...w.trigger.target } : input
              }}
              items={w.steps}
              set={steps => change({ steps })}
            />
            <span className='wfEnd'>结束</span>
          </div>
        </div>
        <aside className='card'>
          <div className='row'>
            <h2>运行检查</h2>
            <button disabled={loading} onClick={() => run(true)}>
              执行记录
            </button>
          </div>
          {runs ? (
            <>
              <button onClick={() => history(undefined)}>← 返回模拟</button>
              {!runs.length && <p>暂无实际执行记录</p>}
              {runs.map((r, i) => (
                <details key={i}>
                  <summary>
                    {new Date(r.time).toLocaleString()} · {status[r.status]}
                  </summary>
                  <Result report={r} />
                </details>
              ))}
            </>
          ) : (
            <>
              <p>直接测试当前草稿，使用模拟返回值，不执行插件或发送真实消息。</p>
              <fieldset disabled={loading} onInput={() => show(undefined)}>
                {w.trigger.kind === 'webhook' ? (
                  <label>
                    模拟 JSON 请求体
                    <textarea rows={5} value={input.body ?? ''} onInput={e => fill({ ...input, body: e.currentTarget.value })} />
                  </label>
                ) : w.trigger.kind === 'timer' ? (
                  <label>
                    模拟时间 · {state.timezone}
                    <input type='datetime-local' value={input.date} onInput={e => fill({ ...input, date: e.currentTarget.value })} />
                  </label>
                ) : (
                  <>
                    {w.trigger.kind === 'message' ? (
                      <label>
                        测试消息
                        <input value={input.text} onInput={e => fill({ ...input, text: e.currentTarget.value })} />
                      </label>
                    ) : (
                      <>
                        <b>{triggerNames[w.trigger.kind]} · 实时预览</b>
                        <div className='actions'>
                          <Upload choose={avatar => fill({ ...input, avatar })} />
                          {input.avatar && <button onClick={() => fill({ ...input, avatar: '' })}>重置头像</button>}
                        </div>
                        <details>
                          <summary>从素材库选择模拟头像</summary>
                          <Gallery selected={input.avatar ?? ''} choose={avatar => fill({ ...input, avatar })} />
                        </details>
                        <small>模拟头像仅用于预览，实际发送时读取成员头像。</small>
                      </>
                    )}
                    <div className='wfFields'>
                      {(['userId', 'userName'] as const).map(k => (
                        <label key={k}>
                          {fields[k]}
                          <input value={input[k]} onInput={e => fill({ ...input, [k]: e.currentTarget.value })} />
                        </label>
                      ))}
                    </div>
                    {w.trigger.kind === 'message' ? (
                      <label>
                        <input type='checkbox' checked={input.mention} onInput={e => fill({ ...input, mention: e.currentTarget.checked })} /> 提及机器人
                      </label>
                    ) : (
                      <label>
                        群组 ID
                        <input value={input.guildId ?? input.targetId} onInput={e => fill({ ...input, guildId: e.currentTarget.value })} />
                      </label>
                    )}
                    <details>
                      <summary>平台、会话与时间</summary>
                      <label>
                        模拟时间 · {state.timezone}
                        <input type='datetime-local' value={input.date} onInput={e => fill({ ...input, date: e.currentTarget.value })} />
                      </label>
                      <Target value={input} set={target => fill({ ...input, ...target })} />
                    </details>
                  </>
                )}
                {used.map(a => (
                  <ResultSample
                    key={a.id}
                    title={a.title}
                    example={a.example}
                    value={examples[a.id] ?? a.example}
                    change={value => {
                      mock({ ...examples, [a.id]: value });
                      show(undefined);
                    }}
                  />
                ))}
              </fieldset>
              <button className='primary' disabled={loading} onClick={() => run()}>
                {loading ? '运行中…' : '▷ 模拟运行'}
              </button>
              {result && <Result report={result} />}
              <details>
                <summary>可用变量</summary>
                <p>点击复制，粘贴到消息或插件参数中。result 代表最近一次动作的返回值。</p>
                <div className='actions'>
                  {Object.keys(fields).map(k => (
                    <button
                      key={k}
                      onClick={() =>
                        navigator.clipboard ? navigator.clipboard.writeText('{{' + k + '}}').catch(() => fail('请手动复制变量')) : fail('请手动复制变量')
                      }
                    >
                      {'{{' + k + '}}'}
                    </button>
                  ))}
                </div>
              </details>
            </>
          )}
          {error && (
            <p role='alert' className='warn'>
              {error}
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}

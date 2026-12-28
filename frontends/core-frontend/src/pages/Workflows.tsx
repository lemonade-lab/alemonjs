import { SearchInput } from '@/components/ui/input-group';
import { ButtonGroup } from '@/components/ui/button-group';
import { Field, FieldGroup } from '@/components/ui/field';
import { Alert } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { useDraft } from './drafts';
import { Collapsible } from '@/components/ui/collapsible';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useConfirm } from '@/components/ui/alert-dialog';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { resolveAPIUrl } from '@/api/runtime';
import { useRef, useState } from 'preact/hooks';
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
import { Dialog, Picture, useConsole } from './shared';
import './workflow.scss';

const triggerNames = { webhook: 'Webhook', timer: '定时触发' };
const fields = {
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
const webhook: Trigger = { kind: 'webhook', target: blank };
const clock: Trigger = { kind: 'timer', at: '09:00', days: weekdays, target: blank };
const send = (text = ''): Operation => ({ kind: 'send', text });
const condition = (): Condition => ({
  kind: 'if',
  field: 'scope',
  operator: 'eq',
  value: 'group',
  yes: [send('群聊通知')],
  no: [send('通知')]
});
const defaultsFor = (kind: Trigger['kind']) =>
  kind === 'timer' ? { name: '每日提醒', steps: [send('早上好，新的一天开始了！')] } : { name: 'Webhook 通知', steps: [send('{{payload.text}}')] };
function draft(timer = false): Workflow {
  return {
    id: Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-'),
    ...defaultsFor(timer ? 'timer' : 'webhook'),
    enabled: false,
    trigger: timer ? clock : webhook
  };
}
function sample(w: Workflow): FlowSample {
  const now = new Date();
  const date = new Date(+now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return {
    body: JSON.stringify({ text: '构建完成', status: 'ok' }, null, 2),
    date: date + 'T' + (w.trigger.kind === 'timer' ? w.trigger.at : '09:00')
  };
}
function Target({ value: v, set }: { value: Destination; set: (v: Destination) => void }) {
  return (
    <FieldGroup className='wfFields'>
      <Field label='会话'>
        {control => (
          <NativeSelect {...control} value={v.scope} onChange={e => set({ ...v, scope: e.currentTarget.value as Destination['scope'] })}>
            {Object.entries(rooms).map(([k, t]) => (
              <option key={k} value={k}>
                {t}
              </option>
            ))}
          </NativeSelect>
        )}
      </Field>
      {(['platform', 'botId', 'targetId'] as const).map(k => (
        <Field key={k} label={fields[k]} required error={!v[k].trim() ? '请填写' + fields[k] : undefined}>
          {control => <Input {...control} placeholder='必填' value={v[k]} onInput={e => set({ ...v, [k]: e.currentTarget.value })} />}
        </Field>
      ))}
    </FieldGroup>
  );
}
function Endpoint({ id }: { id: string }) {
  const ask = useConfirm();
  const { state, token, save } = useConsole();
  const [secret, set] = useState('');
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const exists = !!secret || state.configuredHooks?.includes(id);
  async function rotate() {
    if (exists && !(await ask({ title: '更新令牌', description: '更新令牌后，原调用方将无法再使用旧令牌。继续更新？', action: '更新令牌', destructive: true })))
      return;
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
        <Input readOnly onFocus={e => e.currentTarget.select()} value={resolveAPIUrl('api/console/hooks/' + id)} />
      </label>
      <Button onClick={rotate} disabled={busy}>
        {exists ? '更新独立令牌' : '生成独立令牌'}
      </Button>
      {secret && (
        <label>
          Authorization 请求头 · 仅本次显示
          <Input readOnly onFocus={e => e.currentTarget.select()} value={'Bearer ' + secret} />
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
        <ToggleGroup
          label='触发器类型'
          value={t.kind}
          items={(['webhook', 'timer'] as const).map(value => ({ value, label: triggerNames[value] }))}
          onValueChange={kind => set(kind === 'timer' ? clock : webhook)}
        />
      </div>
      {t.kind === 'webhook' ? (
        <>
          <Target value={t.target} set={target => set({ ...t, target })} />
          <small>保存后生成独立令牌。仅接收扁平 JSON，对外发送目标固定。</small>
        </>
      ) : (
        <>
          <div className='actions'>
            <Input type='time' aria-label='执行时间' value={t.at} onInput={e => set({ ...t, at: e.currentTarget.value })} />
            <small>服务器时区 · {state.timezone}</small>
          </div>
          <div className='wfDays'>
            <div className='row'>
              <span>执行日期</span>
              <small>{t.days.length === 7 ? '每天' : t.days.length ? '每周 ' + t.days.length + ' 天' : '请至少选择一天'}</small>
            </div>
            <ToggleGroup
              multiple
              label='执行日期'
              value={t.days}
              items={weekdays.map(value => ({ value, label: '周' + '日一二三四五六'[value] }))}
              onValueChange={days => set({ ...t, days })}
            />
          </div>
          <Target value={t.target} set={target => set({ ...t, target })} />
          <small>主动发送需要平台支持。启用前请核对机器人与目标 ID。</small>
        </>
      )}
    </section>
  );
}
type Node = Operation | Condition;
const initialRule: Predicate = { field: 'targetId', operator: 'eq', value: '' };
type RuleGroup = { mode: 'all' | 'any'; rules: Predicate[] };
function Tests({ group, set, trigger }: { trigger: Trigger['kind']; group: RuleGroup; set: (g: RuleGroup) => void }) {
  return (
    <div className='wfTests'>
      <div className='actions'>
        <NativeSelect aria-label='条件关系' value={group.mode} onChange={e => set({ ...group, mode: e.currentTarget.value as RuleGroup['mode'] })}>
          <option value='all'>全部满足</option>
          <option value='any'>任一满足</option>
        </NativeSelect>
        <Button disabled={group.rules.length >= 8} onClick={() => set({ ...group, rules: [...group.rules, initialRule] })}>
          ＋ 添加条件
        </Button>
      </div>
      {group.rules.map((r, i) => {
        const patch = (v: Partial<Predicate>) => set({ ...group, rules: group.rules.map((o, j) => (j === i ? { ...o, ...v } : o)) });
        const dynamic = r.field.includes('.');
        return (
          <div className='wfCompare' key={i}>
            <NativeSelect
              aria-label='判断字段'
              value={dynamic ? r.field.split('.')[0] + '.' : r.field}
              onChange={e => patch({ field: e.currentTarget.value as Predicate['field'] })}
            >
              {Object.entries({
                ...fields,
                ...(trigger === 'webhook' || r.field.startsWith('payload.') ? { 'payload.': 'Webhook 字段' } : {}),
                'result.': '结果字段'
              }).map(([k, t]) => (
                <option key={k} value={k}>
                  {t}
                </option>
              ))}
            </NativeSelect>
            <NativeSelect aria-label='判断方式' value={r.operator} onChange={e => patch({ operator: e.currentTarget.value as Predicate['operator'] })}>
              {Object.entries(operators).map(([k, t]) => (
                <option key={k} value={k}>
                  {t}
                </option>
              ))}
            </NativeSelect>
            <Input aria-label='比较值' value={r.value} placeholder='比较值' onInput={e => patch({ value: e.currentTarget.value })} />
            <Button title='移除条件' disabled={group.rules.length === 1} onClick={() => set({ ...group, rules: group.rules.filter((_, j) => j !== i) })}>
              ×
            </Button>
            {dynamic && (
              <Input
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
        trigger={data.trigger}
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
                <Button onClick={() => patch({ ...s, branches: branches.filter((_, j) => i !== j) })}>删除分支</Button>
              </div>
              <Tests trigger={data.trigger} group={b} set={edit} />
              <Actions data={data} branch items={b.then} set={ops => edit({ then: ops as Operation[] })} />
            </div>
          );
        })}
        <div>
          <b>{branches.length ? '默认分支' : '不满足'}</b>
          <Actions data={data} branch items={s.no} set={ops => patch({ ...s, no: ops as Operation[] })} />
        </div>
      </div>
      <Button disabled={branches.length >= 6} onClick={() => patch({ ...s, branches: [...branches, { mode: 'all', rules: [initialRule], then: [send()] }] })}>
        ＋ 否则如果
      </Button>
    </>
  );
}
function Actions({ items, set, data, branch = false }: { data: DraftData; items: Node[]; set: (nodes: Node[]) => void; branch?: boolean }) {
  const { state } = useConsole();
  const actions = state.actions;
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
                <ButtonGroup label={'第 ' + (i + 1) + ' 个节点排序'}>
                  <Button aria-label='上移' title='上移' disabled={!i} onClick={() => move(i, i - 1)}>
                    ↑
                  </Button>
                  <Button aria-label='下移' title='下移' disabled={i === items.length - 1} onClick={() => move(i, i + 1)}>
                    ↓
                  </Button>
                </ButtonGroup>
                <Button aria-label='移除节点' title='移除节点' onClick={() => set(items.filter((_, j) => i !== j))}>
                  ×
                </Button>
              </div>
            </div>
            {s.kind === 'if' ? (
              <Branches s={s} patch={patch} data={context} />
            ) : s.kind === 'delay' ? (
              <label>
                等待秒数 · 1 至 3600
                <Input type='number' min={1} max={3600} value={s.seconds || ''} onInput={e => patch({ ...s, seconds: Number(e.currentTarget.value) })} />
              </label>
            ) : s.kind === 'send' ? (
              <FlowMessage node={s} apply={patch} context={context} />
            ) : (
              <>
                <NativeSelect aria-label='插件动作' value={s.action} onChange={e => patch({ ...s, action: e.currentTarget.value })}>
                  {!action && <option value={s.action}>{s.action ? s.action + ' · 不可用' : '选择插件动作'}</option>}
                  {actions.map(a => (
                    <option value={a.id} key={a.id}>
                      {a.app} · {a.title}
                    </option>
                  ))}
                </NativeSelect>
                <Input
                  aria-label='动作参数'
                  value={s.input}
                  placeholder='输入参数，可用模板变量'
                  onInput={e => patch({ ...s, input: e.currentTarget.value })}
                />
                <small>{action ? '示例返回 · ' + action.example : '请先加载声明 consoleActions 的插件'}</small>
              </>
            )}
          </section>
        );
      })}
      <div className='actions wfAdd'>
        {!branch && <Button onClick={() => set([...items, condition()])}>＋ 条件判断</Button>}
        <Button onClick={() => set([...items, { kind: 'delay', seconds: 5 }])}>＋ 延时</Button>
        <Button onClick={() => set([...items, { kind: 'call', action: actions[0]?.id ?? '', input: '' }])}>＋ 调用插件</Button>
        <Button onClick={() => set([...items, send()])}>＋ 发送消息</Button>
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
      <Button variant='ghost' className='wfZoom' title='放大预览' onClick={() => show(true)}>
        <img src={url} alt='工作流设计图预览' />
      </Button>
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
  const ask = useConfirm();
  const { state, token, busy, save } = useConsole();
  const list = state.workflows;
  const [query, search] = useState('');
  const matching = list.filter(x =>
    [x.name, triggerNames[x.trigger.kind], x.trigger.kind === 'timer' ? x.trigger.at : ''].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  );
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
  const [changed, mark] = useState(false);
  // Keep the initial value per trigger, including a saved task's non-default fields.
  const defaults = useRef(new Map<Trigger['kind'], Trigger>([[w.trigger.kind, w.trigger]]));
  const [revision, base] = useState(state.revision);
  const triggers = useRef(new Map<Trigger['kind'], Trigger>());
  const hidden = [...triggers.current]
    .filter(([kind, t]) => kind !== w.trigger.kind && JSON.stringify(t) !== JSON.stringify(defaults.current.get(kind)))
    .map(([kind]) => triggerNames[kind]);
  const dirty = changed || hidden.length > 0;
  useDraft(dirty);
  const saved = list.find(f => f.id === w.id);
  const original = useRef(w);
  const request = useRef(0);
  const change = (patch: Partial<Workflow>) => {
    request.current++;
    wait(false);
    edit({ ...w, ...patch });
    mark(JSON.stringify({ ...w, ...patch }) !== JSON.stringify(original.current));
    show(undefined);
    fail('');
  };
  async function select(next: Workflow, force = false) {
    if (!force && dirty && !(await ask({ title: '切换工作流', description: '放弃未保存的修改？', action: '放弃修改', destructive: true }))) return;
    request.current++;
    wait(false);
    original.current = next;
    triggers.current.clear();
    defaults.current.clear();
    defaults.current.set(next.trigger.kind, next.trigger);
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
    if (remove && !(await ask({ title: '删除工作流', description: '删除工作流「' + w.name + '」？', action: '删除', destructive: true }))) return;
    if (
      !remove &&
      hidden.length &&
      !(await ask({
        title: '只保存当前触发器？',
        description: '当前为「' + triggerNames[w.trigger.kind] + '」。保存后将丢弃「' + hidden.join('、') + '」的临时修改。',
        action: '仅保存当前触发器',
        destructive: true
      }))
    )
      return;
    const next = remove ? list.filter(x => x.id !== w.id) : saved ? list.map(x => (x.id === w.id ? w : x)) : [...list, w];
    const updated = await save('workflows', next);
    if (updated) {
      select(updated.workflows.find(x => x.id === w.id) ?? updated.workflows[0] ?? draft(), true);
      base(updated.revision);
    }
  }
  async function run(realHistory = false) {
    const id = ++request.current;
    fail('');
    show(undefined);
    wait(true);
    try {
      if (realHistory) {
        const records = await admin<FlowReport[]>(token, 'flow-history', '', {});
        if (id === request.current) history(records.filter(r => r.id === w.id));
      } else {
        history(undefined);
        const report = await admin<FlowReport>(token, 'flow-preview', '', { flow: w, sample: input, examples });
        if (id === request.current) show(report);
      }
    } catch (e) {
      if (id === request.current) fail(e instanceof Error ? e.message : '读取失败');
    } finally {
      if (id === request.current) wait(false);
    }
  }
  if (state.workflowError) return <Alert variant='warning'>{state.workflowError}</Alert>;
  return (
    <div className='wf'>
      <Card>
        <div className='row'>
          <div>
            <h2>任务列表</h2>
            <small>
              {list.filter(x => x.enabled).length} 个运行中 · {list.length} 个已保存
            </small>
          </div>
          <div className='actions'>
            <Button variant='default' onClick={() => select(draft())}>
              ＋ Webhook
            </Button>
            <Button onClick={() => select(draft(true))}>＋ 定时任务</Button>
          </div>
        </div>
        {!!list.length && (
          <>
            <div className='actions mt-3'>
              <SearchInput placeholder='搜索任务、触发方式或时间' value={query} onValueChange={search} />
              {query && <small role='status'>{matching.length ? '匹配 ' + matching.length + ' 个任务' : '没有匹配的任务'}</small>}
            </div>
            <div className='actions wfList'>
              {matching.map(x => (
                <Button key={x.id} aria-current={x.id === w.id ? 'true' : undefined} variant={x.id === w.id ? 'selected' : 'outline'} onClick={() => select(x)}>
                  {x.enabled ? '●' : '○'} {x.name} · {x.trigger.kind === 'timer' ? x.trigger.at : triggerNames[x.trigger.kind]}
                </Button>
              ))}
            </div>
          </>
        )}
      </Card>
      <div className='wfBody'>
        <div>
          <div className='wfBar row'>
            <Input aria-label='任务名称' maxLength={60} value={w.name} onInput={e => change({ name: e.currentTarget.value })} />
            <div className='actions'>
              {dirty && <Badge variant='secondary'>未保存</Badge>}
              <label>
                <Switch checked={w.enabled} onCheckedChange={enabled => change({ enabled })} /> 启用
              </label>
              {saved && (
                <Button variant='destructive' onClick={() => persist(true)} disabled={busy}>
                  删除
                </Button>
              )}
              <Button variant='default' onClick={() => persist()} disabled={busy || loading}>
                {w.enabled ? '保存并启用' : '保存任务'}
              </Button>
            </div>
          </div>
          <div className='wfBoard'>
            {!!hidden.length && (
              <p className='warn' role='status'>
                另有未保存的触发器设置 · {hidden.join('、')}。切换回对应类型可继续编辑。
              </p>
            )}
            <Start
              value={w.trigger}
              set={trigger => {
                if (trigger.kind !== w.trigger.kind) {
                  if (!defaults.current.has(trigger.kind)) defaults.current.set(trigger.kind, trigger);
                  triggers.current.set(w.trigger.kind, w.trigger);
                  trigger = triggers.current.get(trigger.kind) ?? trigger;
                }
                const from = defaultsFor(w.trigger.kind);
                const to = defaultsFor(trigger.kind);
                change({
                  trigger,
                  ...(!saved && w.name === from.name ? { name: to.name } : {}),
                  ...(!saved && JSON.stringify(w.steps) === JSON.stringify(from.steps) ? { steps: to.steps } : {})
                });
                if (trigger.kind === 'timer') fill({ ...input, date: input.date.slice(0, 10) + 'T' + trigger.at });
              }}
            />
            {w.trigger.kind === 'webhook' && saved?.trigger.kind === 'webhook' && <Endpoint key={w.id} id={w.id} />}
            <Actions
              data={{
                trigger: w.trigger.kind,
                previous: [],
                examples,
                input: { ...input, ...w.trigger.target }
              }}
              items={w.steps}
              set={steps => change({ steps })}
            />
            <span className='wfEnd'>结束</span>
          </div>
        </div>
        <Card as='aside'>
          <div className='row'>
            <h2>运行检查</h2>
            <Button disabled={loading} onClick={() => run(true)}>
              执行记录
            </Button>
          </div>
          {runs ? (
            <>
              <Button onClick={() => history(undefined)}>← 返回模拟</Button>
              {!runs.length && <p>暂无实际执行记录</p>}
              {runs.map((r, i) => (
                <Collapsible
                  key={i}
                  label={
                    <>
                      {new Date(r.time).toLocaleString()} · {status[r.status]}
                    </>
                  }
                >
                  <Result report={r} />
                </Collapsible>
              ))}
            </>
          ) : (
            <>
              <p>直接测试当前草稿，使用模拟返回值，不执行插件或发送真实消息。</p>
              <fieldset disabled={loading} onInput={() => show(undefined)}>
                {w.trigger.kind === 'webhook' ? (
                  <label>
                    模拟 JSON 请求体
                    <Textarea rows={5} value={input.body ?? ''} onInput={e => fill({ ...input, body: e.currentTarget.value })} />
                  </label>
                ) : (
                  <label>
                    模拟时间 · {state.timezone}
                    <Input type='datetime-local' value={input.date} onInput={e => fill({ ...input, date: e.currentTarget.value })} />
                  </label>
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
              <Button variant='default' disabled={loading} onClick={() => run()}>
                {loading ? '运行中…' : '▷ 模拟运行'}
              </Button>
              {result && <Result report={result} />}
              <Collapsible label={<>可用变量</>}>
                <p>点击复制，粘贴到消息或插件参数中。result 代表最近一次动作的返回值。</p>
                <div className='actions'>
                  {Object.keys(fields).map(k => (
                    <Button
                      key={k}
                      onClick={() =>
                        navigator.clipboard ? navigator.clipboard.writeText('{{' + k + '}}').catch(() => fail('请手动复制变量')) : fail('请手动复制变量')
                      }
                    >
                      {'{{' + k + '}}'}
                    </Button>
                  ))}
                </div>
              </Collapsible>
            </>
          )}
          {error && <Alert variant='warning'>{error}</Alert>}
        </Card>
      </div>
    </div>
  );
}

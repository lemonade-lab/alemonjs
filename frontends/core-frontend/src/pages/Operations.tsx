import './policies.scss';
import { Bell, Clock } from 'lucide-preact';
import { Empty } from '@/components/ui/empty-icon';
import { useNavigation } from './navigation';
import { useDraft, useChanged, DraftContext } from './drafts';
import { Summary } from './Summary';
import { useContext, useEffect, useRef, useState } from 'preact/hooks';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Alert } from '@/components/ui/alert';
import { useConfirm } from '@/components/ui/alert-dialog';
import { admin } from '../api/console';
import { Dialog, useConsole, EditorActions, Task, Sections } from './shared';
import { useVisiblePoll } from './useVisiblePoll';
import './operations.scss';

import { lazy } from 'preact/compat';
import type { Access, Delivery, Policy, Responses, Target } from './operationTypes';
import { Hour, withoutKey, type Params, type Context } from './operationShared';
const Commands = lazy(() => import('./Commands'));
const Updates = lazy(() => import('./Updates'));
const tips = [
  '检查版本后再切换。Git 插件使用独立运行目录，保留原始仓库。',
  '同一行的条件同时满足才匹配。拒绝优先，全局限制始终有效。',
  '按处理顺序查看已注册的消息指令。匹配测试不执行处理器。',
  '保留最近 30 个有效配置快照。恢复前会自动备份，文件归属沿用当前布局。',
  '启动、结束时间留空时立即生效且不自动结束。数值为 0 时关闭对应限制。平台、账号和主人豁免作用于接收策略。插件名限定维护和并发。队列与发送间隔作用于全部账号。',
  '每 15 秒检查一次。阈值为 0 时关闭该项，同一异常五分钟内仅通知一次。',
  '任务执行中禁止重入。超时会标记并等待原任务结束，无法撤销已产生的业务操作。'
];
const stamp = (time: number) => (time ? new Date(time).toLocaleString() : '—');
function screen<K extends keyof Responses>(page: K, View: (props: Context<K>) => preact.ComponentChildren) {
  return (index: number) => <OperationPage key={page} index={index} page={page} View={View} />;
}
const screens = [
  screen('updates', Updates),
  screen('scope', Scope),
  screen('commands', Commands),
  screen('backups', Backups),
  screen('traffic', Traffic),
  screen('alerts', Alerts),
  screen('tasks', Tasks)
];
export default function Operations({ index }: { index: number }) {
  return screens[index](index);
}
function OperationPage<K extends keyof Responses>({ index, page, View }: { index: number; page: K; View: (props: Context<K>) => preact.ComponentChildren }) {
  const { token, save, busy } = useConsole();
  const ask = useConfirm();
  const [data, set] = useState<Responses[K]>();
  const [error, fail] = useState('');
  const [loading, wait] = useState(false);
  const [generation, reset] = useState(0);
  const request = useRef(0);
  const { page: screen } = useNavigation();
  async function read<P extends keyof Responses>(params: Params & { page: P }) {
    try {
      fail('');
      return await admin<Responses[P]>(token, 'ops-read', '', params);
    } catch (e) {
      fail(String(e));
      return undefined;
    }
  }
  async function refresh(clear = false) {
    const id = ++request.current;
    const value = await read({ page });
    if (value && id === request.current) {
      set(value);
      if (clear) reset(v => v + 1);
    }
  }
  useEffect(() => {
    void refresh();
    return () => {
      request.current++;
    };
  }, []);
  useVisiblePoll(page === 'tasks' && !busy && !loading, 5000, () => refresh());
  async function write(params: Params, confirmation?: string) {
    if (busy || loading) return false;
    if (confirmation && !(await ask({ title: '操作确认', description: confirmation, action: '确认执行', destructive: true }))) return false;
    wait(true);
    try {
      const result = await save('ops-write', params);
      if (!result) return false;
      await refresh(true);
      return true;
    } finally {
      wait(false);
    }
  }
  const drafts = useContext(DraftContext);

  return (
    <div className='ops-center'>
      <Card>
        <div className='row'>
          <Task title='使用说明'>
            <p>{screen === 23 ? '仅在故障排查完成后恢复服务。' : screen === 20 ? '在不同实例之间转移指令规则。' : tips[index]}</p>
          </Task>
          <Button
            disabled={busy || loading}
            onClick={async () => {
              if (drafts.size && !(await ask({ title: '重新读取', description: '将替换当前编辑内容。', action: '重新读取' }))) return;
              wait(true);
              try {
                await refresh(true);
              } finally {
                wait(false);
              }
            }}
          >
            重新读取
          </Button>
          <fieldset id='editor-actions' disabled={busy || loading} />
        </div>
        {error && <Alert variant='warning'>{error}</Alert>}
        {(loading || busy) && (
          <p className='fixed bottom-4 right-4 z-50 bg-card p-2' role='status'>
            操作执行中，请勿重复提交
          </p>
        )}
      </Card>
      {data ? (
        <fieldset disabled={busy || loading}>
          <View key={generation} data={data} read={read} write={write} />
        </fieldset>
      ) : (
        !error && <p>读取中…</p>
      )}
    </div>
  );
}
const selectors = { platform: '平台', botId: '机器人账号', channelId: '群聊或频道', userId: '用户' };
function Selector({ value, set, probe = false }: { probe?: boolean; value: Target; set: (v: Target) => void }) {
  const change = (k: string, v: string) => {
    const next = v ? { ...value, [k]: v } : withoutKey(value, k);
    if (probe && next.scope === 'private') delete next.channelId;
    set(next);
  };
  return (
    <div className='op-fields'>
      {Object.entries(selectors).map(([k, label]) => (
        <label key={k}>
          {label}
          <Input disabled={probe && value.scope === 'private' && k === 'channelId'} value={value[k] || ''} onInput={e => change(k, e.currentTarget.value)} />
        </label>
      ))}
      <label>
        会话类型
        <select value={value.scope || ''} onChange={e => change('scope', e.currentTarget.value)}>
          {!probe && <option value=''>不限</option>}
          <option value='channel'>群聊</option>
          <option value='private'>私聊</option>
        </select>
      </label>
    </div>
  );
}
function Scope({ data, read, write }: Context<'scope'>) {
  const [row, pick] = useState(data.items[0]);
  const [access, set] = useState<Access>(row?.access || {});
  const [edit, editRule] = useState<{ k: string; i: number; value: Target }>();
  const [target, choose] = useState<Target>({ scope: 'channel' });
  const [verdict, show] = useState<Responses['probe']>();
  const guard = useDraft(JSON.stringify(access) !== JSON.stringify(row?.access || {}));
  const probeId = useRef(0);
  if (!row) return <Card>请先在应用管理中配置插件</Card>;
  return (
    <Card>
      <label>
        选择插件
        <select
          value={row.name}
          onChange={e => {
            const next = data.items.find(a => a.name === e.currentTarget.value);
            e.currentTarget.value = row.name;
            void guard(() => {
              probeId.current++;
              if (!next) return;
              pick(next);
              set(next.access || {});
              show(undefined);
            })();
          }}
        >
          {data.items.map(a => (
            <option key={a.name}>{a.name}</option>
          ))}
        </select>
      </label>
      <p>留空的条件不限。指定群聊时必须同时填写平台。空白允许名单会拒绝全部消息。</p>
      <Sections names={['拒绝名单', '允许名单']}>
        {['deny', 'allow'].map(k => {
          const rows: Target[] = access[k] || [];
          return (
            <div key={k} className='op-block'>
              <div className='row'>
                <Button onClick={() => editRule({ k, i: rows.length, value: {} })}>添加{k === 'allow' ? '允许' : '拒绝'}规则</Button>
                {access[k] && <Button onClick={() => set(withoutKey(access, k))}>移除名单</Button>}
              </div>
              {!rows.length && <p>{access[k] && k === 'allow' ? '拒绝全部' : '未限制'}</p>}
              <div className='data-list'>
                {rows.map((value, i) => (
                  <div key={i} className='row'>
                    <Button onClick={() => editRule({ k, i, value })}>
                      {Object.entries(value)
                        .map(([name, v]) => (name === 'scope' ? (v === 'private' ? '私聊' : '群聊') : selectors[name as keyof typeof selectors] + ' ' + v))
                        .join(' · ') || '不限条件'}
                    </Button>
                    <Button onClick={() => set({ ...access, [k]: rows.filter((_, j) => i !== j) })}>删除此行</Button>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </Sections>
      {edit && (
        <Dialog title={edit.k === 'deny' ? '拒绝规则' : '允许规则'} close={() => editRule(undefined)}>
          <Selector value={edit.value} set={value => editRule({ ...edit, value })} />
          <Button
            className='commit'
            variant='default'
            onClick={() => {
              const rows = [...(access[edit.k] || [])];
              rows[edit.i] = edit.value;
              set({ ...access, [edit.k]: rows });
              editRule(undefined);
            }}
          >
            应用规则
          </Button>
        </Dialog>
      )}
      <EditorActions>
        <Button
          onClick={() =>
            write({ op: 'scope', name: row.name, access: Object.keys(access).length ? access : null }, '保存 ' + row.name + ' 的作用范围并立即生效？')
          }
        >
          保存作用范围
        </Button>
      </EditorActions>
      <Task title='验证已生效规则'>
        <Selector
          probe
          value={target}
          set={v => {
            probeId.current++;
            choose(v);
            show(undefined);
          }}
        />
        <Button
          className='commit'
          onClick={async () => {
            const id = ++probeId.current;
            const value = await read({ page: 'probe', name: row.name, target });
            if (id === probeId.current) show(value);
          }}
        >
          测试范围
        </Button>
        <p role='status'>
          {verdict && (
            <>
              {verdict.allowed ? '允许' : '拒绝'} · {verdict.rule}
            </>
          )}
        </p>
      </Task>
    </Card>
  );
}
function Backups({ data, write, read }: Context<'backups'>) {
  const [hour, set] = useState<number>(data.hour);
  const [pending, requestDiff] = useState(false);
  const [diff, show] = useState<{ id: string; rows: Responses['diff'] }>();
  return (
    <Card>
      <div className='row'>
        <h2>配置备份 · {data.items.length}</h2>
        <Button onClick={() => write({ op: 'backup' })}>立即备份</Button>
      </div>
      <Task title='定时备份'>
        <div className='op-fields'>
          <Hour value={hour} set={set} />
          <Button onClick={() => write({ op: 'backup-hour', hour })}>保存定时备份</Button>
        </div>
      </Task>
      <div className='data-list'>
        {data.items.map(r => (
          <div className='op-block' key={r.id}>
            <div className='row'>
              <b>{stamp(r.time)}</b>
              <span>
                {r.action} · {r.actor}
              </span>
              <Button
                disabled={pending}
                onClick={async () => {
                  requestDiff(true);
                  const rows = await read({ page: 'diff', id: r.id });
                  requestDiff(false);
                  if (rows) show({ id: r.id, rows });
                }}
              >
                对比当前配置
              </Button>
            </div>
            {diff?.id === r.id && diff && (
              <Dialog title='配置差异' close={() => show(undefined)}>
                <div className='data-list'>
                  {diff.rows.map(d => (
                    <div key={JSON.stringify(d.path)} className='row'>
                      <span>
                        {d.path.join(' / ')} · {d.now} → {d.saved} · {d.effect}
                      </span>
                      <Button onClick={() => write({ op: 'restore', id: r.id, path: d.path }, '仅恢复 ' + d.path.join(' / ') + '？')}>恢复此项</Button>
                    </div>
                  ))}
                </div>
                {diff.rows.length ? (
                  <Button onClick={() => write({ op: 'restore', id: r.id }, '恢复全部有效配置？端口等设置需重启生效。')}>整体恢复</Button>
                ) : (
                  <p>内容一致</p>
                )}
              </Dialog>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}
type Field = [string, string, 'check' | 'time' | 'text' | 'secret' | 'number'];
function Rules<T extends Policy>({ fields, rule, set }: { fields: Field[]; rule: T; set: (value: T) => void }) {
  return (
    <div className='op-fields policy-fields'>
      {fields.map(([key, label, type]) => {
        const value = rule[key];
        const update = (v: Policy[string]) => set({ ...rule, [key]: v });
        if (type === 'check')
          return (
            <label key={key}>
              <input type='checkbox' checked={!!value} onChange={() => update(!value)} />
              {label}
            </label>
          );
        if (type === 'time')
          return (
            <label key={key}>
              {label}
              <Input
                type='datetime-local'
                value={value ? new Date(Number(value) - new Date(Number(value)).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''}
                onInput={e => update(e.currentTarget.value ? new Date(e.currentTarget.value).getTime() : 0)}
              />
            </label>
          );
        return (
          <label key={key}>
            {label}
            <Input
              type={type === 'secret' ? 'password' : type}
              autoComplete='off'
              min={type === 'number' ? 0 : undefined}
              value={value === undefined ? '' : String(value)}
              onInput={e => update(type === 'number' ? +e.currentTarget.value : e.currentTarget.value)}
            />
          </label>
        );
      })}
    </div>
  );
}
const maintenance: Field[] = [
  ['maintenance', '启用维护', 'check'],
  ['app', '维护插件（留空为全局）', 'text'],
  ['platform', '限定平台', 'text'],
  ['bot', '限定账号', 'text'],
  ['start', '开始时间', 'time'],
  ['end', '结束时间', 'time'],
  ['note', '维护提示', 'text'],
  ['exempt', '主人豁免', 'check']
];
const traffic: Field[] = [
  ['sender', '用户每分钟上限', 'number'],
  ['group', '群聊每分钟上限', 'number'],
  ['concurrent', '单插件并发上限', 'number'],
  ['duplicate', '重复文本窗口（毫秒）', 'number'],
  ['loop', '拦截机器人消息', 'check'],
  ['queue', '发送队列容量', 'number'],
  ['spacing', '发送间隔（毫秒）', 'number'],
  ['memory', '内存降级阈值（MiB）', 'number']
];
const thresholds: Field[] = [
  ['offline', '离线秒数', 'number'],
  ['errors', '插件连续异常次数', 'number'],
  ['memory', '进程内存（MiB）', 'number'],
  ['disk', '剩余磁盘低于（MiB）', 'number'],
  ['failures', '发送失败率（%）', 'number'],
  ['backlog', '队列积压条数', 'number']
];
const actions: Field[] = [
  ['reconnect', '离线自动重连', 'check'],
  ['pause', '连续异常暂停插件', 'check'],
  ['protectUpdates', '观察期异常自动回退兼容版本，否则暂停', 'check']
];
const initial = <T extends Policy>(fields: Field[], value: T) => ({
  ...Object.fromEntries(fields.map(([k, , type]) => [k, type === 'check' ? false : type === 'number' || type === 'time' ? 0 : ''])),
  ...value
});
function Traffic({ data, write }: Context<'traffic'>) {
  const [rule, set] = useState<Policy>(() => initial([...maintenance, ...traffic], data.rule));
  useChanged(rule);
  return (
    <Card>
      <p>
        维护{data.active ? '生效中' : '未生效'} · 积压 {data.window.pending}
      </p>
      <Sections names={['接收', '队列', '维护范围', '维护时间']}>
        {[traffic.slice(0, 4), traffic.slice(4), maintenance.slice(0, 4), maintenance.slice(4)].map((fields, i) => (
          <Rules key={i} fields={fields} rule={rule} set={set} />
        ))}
      </Sections>
      <EditorActions>
        <Button variant='default' onClick={() => write({ op: 'traffic', rule }, '确认立即应用维护和流量规则？')}>
          保存流量策略
        </Button>
      </EditorActions>
    </Card>
  );
}
function PushSettings({ value, apply, close }: { value: Delivery; apply: (next: Delivery) => void; close: () => void }) {
  const [draft, change] = useState(value);
  const guard = useChanged(draft);
  const cancel = guard(close);
  type FieldName = 'bot' | 'destination' | 'webhook';
  const [error, fail] = useState<{ field: FieldName; message: string }>();
  const form = useRef<HTMLFormElement>(null);
  function invalid(field: FieldName, message: string) {
    fail({ field, message });
    form.current?.querySelector<HTMLInputElement>('input[name="' + field + '"]')?.focus();
  }
  function feedback(field: FieldName) {
    return (
      error?.field === field && (
        <p className='field-error' id='delivery-error' role='alert'>
          {error.message}
        </p>
      )
    );
  }
  function attributes(field: FieldName) {
    return { name: field, 'aria-invalid': error?.field === field, 'aria-describedby': error?.field === field ? 'delivery-error' : undefined };
  }
  function update(key: string, v: string | boolean) {
    if (
      key === error?.field ||
      (key === 'clear' && error?.field === 'webhook') ||
      (error && error.field !== 'webhook' && (key === 'bot' || key === 'destination'))
    )
      fail(undefined);
    change({ ...draft, [key]: v });
  }
  function commit() {
    const bot = draft.bot.trim(),
      destination = draft.destination.trim(),
      webhook = draft.clear ? '' : draft.webhook.trim();
    if (!!bot !== !!destination) return invalid(bot ? 'destination' : 'bot', '请同时填写发送机器人账号和目标，或同时留空。');
    if (webhook) {
      try {
        const url = new URL(webhook);
        if (url.username || url.password || !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))))
          throw Error();
      } catch {
        return invalid('webhook', 'Webhook 请使用 HTTPS 或本机地址，不可包含登录凭据。');
      }
    }
    apply({ ...draft, bot, destination, webhook });
    close();
  }
  return (
    <Dialog icon={Bell} title='告警推送设置' close={cancel}>
      <form
        ref={form}
        className='stack delivery-form'
        onSubmit={e => {
          e.preventDefault();
          commit();
        }}
      >
        <div className='delivery-target' role='group' aria-label='推送方式'>
          {[false, true].map(channel => (
            <Button
              key={String(channel)}
              type='button'
              aria-pressed={channel === draft.channel}
              variant={channel === draft.channel ? 'selected' : 'ghost'}
              onClick={() => update('channel', channel)}
            >
              {channel ? '群聊' : '私聊'}
            </Button>
          ))}
        </div>
        <label>
          发送机器人账号
          <Input {...attributes('bot')} value={draft.bot} autoComplete='off' placeholder='机器人账号' onInput={e => update('bot', e.currentTarget.value)} />
        </label>
        {feedback('bot')}
        <label>
          {draft.channel ? '目标群号' : '目标用户'}
          <Input
            {...attributes('destination')}
            value={draft.destination}
            autoComplete='off'
            placeholder={draft.channel ? '填写接收告警的群号' : '填写接收告警的用户 ID'}
            onInput={e => update('destination', e.currentTarget.value)}
          />
        </label>
        {feedback('destination')}
        <label>
          Webhook 地址
          <Input
            type='password'
            autoComplete='new-password'
            maxLength={2048}
            disabled={draft.clear}
            {...attributes('webhook')}
            value={draft.webhook}
            placeholder={draft.configured ? '已保存，留空保持原值' : '可选 · HTTPS'}
            onInput={e => update('webhook', e.currentTarget.value)}
          />
        </label>
        {feedback('webhook')}
        {draft.configured && (
          <label className='clear-webhook'>
            <input type='checkbox' checked={draft.clear} onChange={e => update('clear', e.currentTarget.checked)} />
            清除已存 Webhook
          </label>
        )}
        <p className='setting-note'>应用后还需保存告警规则才会生效。此处不会发送消息。</p>
        <div className='actions'>
          <Button type='button' variant='ghost' onClick={cancel}>
            取消
          </Button>
          <Button type='submit' variant='default'>
            应用设置
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
function Alerts({ data, write }: Context<'alerts'>) {
  const [editing, show] = useState(false);
  const [rule, set] = useState<Delivery>(() =>
    initial([...thresholds, ...actions], { webhook: '', clear: false, bot: '', destination: '', channel: false, ...data.rule })
  );
  useChanged(rule);
  return (
    <>
      <Card>
        <Sections names={['运行阈值', '资源阈值', '自动恢复', '告警推送']}>
          <Rules fields={thresholds.slice(0, 3)} rule={rule} set={set} />
          <Rules fields={thresholds.slice(3)} rule={rule} set={set} />

          <Rules fields={actions} rule={rule} set={set} />
          <>
            <div className='row delivery-summary'>
              <div>
                <strong>{rule.bot && rule.destination ? (rule.channel ? '群聊' : '私聊') + ' · ' + rule.destination : '未设置消息接收方'}</strong>
                <p>
                  {rule.bot && '发送账号 ' + rule.bot + ' · '}Webhook {rule.clear ? '待清除' : rule.webhook ? '待更新' : rule.configured ? '已配置' : '未配置'}
                </p>
              </div>
              <Button onClick={() => show(true)}>推送设置</Button>
            </div>
            <p>暂停仅影响当前运行实例。未配置推送时仍会记录告警。</p>
          </>
        </Sections>
        <EditorActions>
          <Button
            variant='default'
            onClick={() =>
              write(
                { op: 'alerts', rule },
                '达到阈值时会执行选中的恢复操作。' +
                  (rule.bot ? '消息将发送至' + (rule.channel ? '群聊' : '用户') + ' ' + rule.destination + '。' : '') +
                  (rule.clear ? '将清除已保存的 Webhook。' : rule.webhook ? '将更新 Webhook。' : '') +
                  '确认保存？'
              )
            }
          >
            保存告警规则
          </Button>
        </EditorActions>
        {editing && <PushSettings value={rule} apply={set} close={() => show(false)} />}
        <Task title={'最近告警 · ' + data.events.length}>
          <div className='data-list'>
            {!data.events.length && <Empty icon={Bell}>暂无告警记录</Empty>}
            {data.events.map((r, i: number) => (
              <p key={i}>
                {stamp(r.time)} · {r.text} · {r.result}
              </p>
            ))}
          </div>
        </Task>
      </Card>
    </>
  );
}
function Tasks({ data, write }: Context<'tasks'>) {
  const [query, filter] = useState('');
  const [timeouts, edit] = useState<Record<string, number>>({});
  const rows = [...data.tasks, ...data.completed].filter(r => [r.appName, r.id, r.type].join(' ').includes(query));
  return (
    <Card>
      <div className='row'>
        <h2>调度任务 · {rows.length}</h2>
        <Input aria-label='筛选任务' placeholder='插件或任务编号' value={query} onInput={e => filter(e.currentTarget.value)} />
      </div>
      <Summary
        values={{
          计划任务: data.tasks.length,
          执行中: data.tasks.filter(r => r.running).length,
          暂停: data.tasks.filter(r => r.status === 'paused').length
        }}
      />
      {!rows.length && <Empty icon={Clock}>{query ? '未找到匹配任务' : '暂无调度任务'}</Empty>}
      <div className='data-list'>
        {rows.map(r => {
          const action = (mode: string, ms?: number) =>
            write({ op: 'task', id: r.id, mode, ms }, mode === 'run' ? '立即执行真实任务？一次性任务执行后将从计划中移除。' : undefined);
          return (
            <div className='op-block' key={r.id}>
              <div className='row'>
                <b>
                  {r.appName} · {r.label} {r.mode} · {r.type} {r.cron || (r.ms !== undefined ? r.ms + ' ms' : '')}
                </b>
                <span>
                  {r.running ? '执行中' : r.status === 'paused' ? '已暂停' : r.status ? '等待调度' : '已结束'} · {r.id}
                </span>
              </div>
              <p>
                上次 {stamp(r.history[0]?.start)} · 下次 {stamp(r.next)} · 跳过 {r.skipped || 0} 次
              </p>
              {r.status && (
                <Task title='任务操作'>
                  <div className='op-fields'>
                    {r.cancellable && <Button onClick={() => action('abort')}>取消本次</Button>}
                    <Button disabled={r.running} onClick={() => action('run')}>
                      运行一次
                    </Button>
                    <Button onClick={() => action(r.status === 'paused' ? 'resume' : 'pause')}>{r.status === 'paused' ? '恢复任务' : '暂停任务'}</Button>
                    <label>
                      超时毫秒
                      <Input min={0} type='number' value={timeouts[r.id] ?? r.timeout} onInput={e => edit({ ...timeouts, [r.id]: +e.currentTarget.value })} />
                    </label>
                    <Button onClick={() => action('timeout', timeouts[r.id] ?? r.timeout)}>设置超时</Button>
                  </div>
                </Task>
              )}
              <Task title={'执行历史 · ' + r.history.length}>
                <div className='data-list'>
                  {r.history.map((h, i: number) => (
                    <p key={i}>
                      {stamp(h.start)} · {h.outcome} · {h.elapsed} ms {h.reason}
                    </p>
                  ))}
                </div>
              </Task>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

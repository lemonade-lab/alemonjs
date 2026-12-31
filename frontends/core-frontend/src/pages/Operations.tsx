import { useEffect, useRef, useState } from 'preact/hooks';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Alert } from '@/components/ui/alert';
import { useConfirm } from '@/components/ui/alert-dialog';
import { admin } from '../api/console';
import { useConsole } from './shared';
import { useVisiblePoll } from './useVisiblePoll';
import './operations.scss';

type Data = Record<string, any>;
type Context = { data: Data; read: (params: Data) => Promise<any>; write: (params: Data, confirmation?: string) => Promise<boolean> };
const pages = ['updates', 'scope', 'commands', 'backups', 'traffic', 'alerts', 'tasks'];
const tips = [
  '检查版本后再切换。Git 插件使用独立运行目录，保留原始仓库。',
  '同一行的条件同时满足才匹配。拒绝优先，全局限制始终有效。',
  '按处理顺序查看已注册的消息指令。匹配测试不执行处理器。',
  '保留最近 30 个有效配置快照。恢复前会自动备份，文件归属沿用当前布局。',
  '启动时间和结束时间留空时立即生效且不自动结束。数值为 0 时关闭对应限制。',
  '每 15 秒检查一次。阈值为 0 时关闭该项，同一异常五分钟内仅通知一次。',
  '任务执行中禁止重入。超时会标记并等待原任务结束，无法撤销已产生的业务操作。'
];
const stamp = (time: number) => (time ? new Date(time).toLocaleString() : '—');
function Hour({ value, set }: { value: number; set: (n: number) => void }) {
  return (
    <label>
      每日执行时间
      <select value={value} onChange={e => set(+e.currentTarget.value)}>
        <option value={-1}>不自动执行</option>
        {Array.from({ length: 24 }, (_, i) => (
          <option key={i} value={i}>
            {String(i).padStart(2, '0')}:00
          </option>
        ))}
      </select>
    </label>
  );
}
export default function Operations({ index }: { index: number }) {
  const { token, save, busy } = useConsole();
  const ask = useConfirm();
  const [data, set] = useState<Data>();
  const [error, fail] = useState('');
  const [loading, wait] = useState(false);
  const [generation, reset] = useState(0);
  const request = useRef(0);
  const page = pages[index];
  async function read(params: Data) {
    try {
      fail('');
      return await admin<Data>(token, 'ops-read', '', params);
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
  useVisiblePoll(page === 'tasks' && !busy && !loading, 5000, refresh);
  async function write(params: Data, confirmation?: string) {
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
  const View = [Updates, Scope, Commands, Backups, Traffic, Alerts, Tasks][index];
  return (
    <div className='ops-center'>
      <Card>
        <div className='row'>
          <p>{tips[index]}</p>
          <Button disabled={busy || loading} onClick={() => refresh(true)}>
            重新读取
          </Button>
        </div>
        {error && <Alert variant='warning'>{error}</Alert>}
        {(loading || busy) && <p role='status'>操作执行中，请勿重复提交</p>}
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
function Updates(ctx: Context) {
  const { data, write } = ctx;
  const [selected, select] = useState<string[]>([]);
  const [checks, setChecks] = useState<Record<string, Data>>({});
  const [checking, setChecking] = useState(false);
  const health = data.health;
  if (health?.safe)
    return (
      <Card>
        <h2>安全模式 · 业务暂停</h2>
        <p>第三方插件、平台和业务任务未启动。可在应用管理停用故障插件，或在配置历史恢复设置。{health.reason}</p>
        {data.items.map((r: Data) => (
          <div key={r.name} className='op-block'>
            {r.name} · {r.phase || r.current || '本地版本'}
            {r.canRestore && !r.phase && (
              <Button disabled={r.locked} onClick={() => write({ op: 'safe-rollback', name: r.name }, '仅切换上次版本指针，恢复启动前不会执行插件。')}>
                回退上一版
              </Button>
            )}
          </div>
        ))}
        {health.guarded ? (
          <Button onClick={() => write({ op: 'resume-service' }, '退出安全模式并重启，连接将断开，请重新登录。')}>恢复正常启动</Button>
        ) : (
          <p>修复后停止安全进程，按原方式启动。</p>
        )}
      </Card>
    );
  async function checkAll() {
    setChecking(true);
    try {
      for (const name of selected) {
        const branch = checks[name]?.branch;
        setChecks(prev => {
          const next = { ...prev };
          delete next[name];
          return next;
        });
        const info = await ctx.read({ page: 'inspect', name, branch });
        if (info)
          setChecks(prev => ({
            ...prev,
            [name]: { ...info, version: info.versions.includes(checks[name]?.version) ? checks[name].version : info.versions[0] }
          }));
      }
    } finally {
      setChecking(false);
    }
  }
  return (
    <>
      <Card>
        <div className='row'>
          <h2>更新中心 · {data.items.length}</h2>
          <Button disabled={!selected.length || checking} onClick={checkAll}>
            {checking ? '正在检查…' : '批量检查'}
          </Button>
          <Button
            disabled={!selected.length || checking || selected.some(n => !checks[n]?.versions.length)}
            onClick={() =>
              write(
                { op: 'batch', items: selected.map(name => ({ name, version: checks[name].version, branch: checks[name].branch })) },
                '依次更新并重载 ' + selected.join('、') + '。仅安装可信代码，Git 构建脚本将在本机运行。'
              )
            }
          >
            更新所选 · {selected.length}
          </Button>
        </div>
        {health && (
          <details>
            <summary>
              运行健康 · {health.ready ? '已就绪' : '未就绪'} · {health.tasks} 个任务
            </summary>
            <p>
              心跳延迟 {health.delay} ms · {health.guarded ? '独立守护' : '常规启动'}
            </p>
            {health.resources.map((r: Data) => (
              <p key={r.name}>
                {r.name} · 已登记 {r.count} · 已释放 {r.released} · 残留 {r.residual} {r.kinds.join(' / ')}
              </p>
            ))}
            {health.handover.map((r: Data) => (
              <p key={r.name}>
                {r.name} · 等待 {r.pending} · 已分发 {r.dispatched} · 过期 {r.expired} · 拒绝 {r.rejected}
              </p>
            ))}
          </details>
        )}
        {data.observations?.map((r: Data) => (
          <p key={r.name}>
            {r.name} · {r.state} · 调用 {r.calls} · 失败 {r.failed} · 平均 {r.avg} ms
          </p>
        ))}
        {!data.items.length && <p>暂无市场插件或独立 Git 插件</p>}
        {data.results.map((r: Data) => (
          <p key={r.name}>
            {r.name} · {r.result}
          </p>
        ))}
      </Card>
      {data.items.map((row: Data) => (
        <UpdateItem
          {...ctx}
          key={row.name}
          row={row}
          checked={selected.includes(row.name)}
          info={checks[row.name]}
          view={value => setChecks(prev => ({ ...prev, [row.name]: value }))}
          checking={checking}
          toggle={() => select(v => (v.includes(row.name) ? v.filter(n => n !== row.name) : [...v, row.name]))}
        />
      ))}
    </>
  );
}
function UpdateItem({
  row,
  read,
  write,
  checked,
  toggle,
  info,
  view,
  checking
}: Context & { view: (v: Data) => void; checking: boolean; row: Data; checked: boolean; toggle: () => void; info?: Data }) {
  const [item, set] = useState(row);
  const [migrate, allow] = useState(false);
  const version = info?.version;
  const [loading, wait] = useState(false);
  const locked = row.locked || !row.enabled || !!row.phase;
  const versions = info;
  async function inspect(branch?: string) {
    allow(false);
    wait(true);
    try {
      const value = await read({ page: 'inspect', name: row.name, branch });
      if (value) {
        view({ ...value, version: value.versions[0] });
        set({ ...item, branch: value.branch || '' });
      }
    } finally {
      wait(false);
    }
  }
  const change = (v: string, rollback = false) =>
    write(
      { op: 'batch', items: [{ name: row.name, branch: versions?.branch, version: v, rollback, confirmMigration: !rollback && migrate }] },
      (rollback ? '回退' : migrate ? '允许执行包括不可逆迁移在内的升级脚本，切换' : '安装依赖并切换') + '至 ' + v + '。将执行插件代码，业务数据不会回退。'
    );
  return (
    <Card>
      <div className='row'>
        <label>
          <input type='checkbox' disabled={locked} checked={checked} onChange={toggle} />
          <b>{row.name}</b>
        </label>
        <span>
          {row.git ? 'Git' : '市场'} · {row.enabled ? (row.locked ? '已锁定' : '可更新') : '已停用'}
        </span>
        <Button disabled={loading || checking} onClick={() => inspect(versions?.branch)}>
          {loading ? '检查中…' : '检查版本'}
        </Button>
      </div>
      <p>
        当前版本 · {versions?.current || row.current || '检查后显示'} {versions?.local && ' · 本地分支 ' + versions.local}
      </p>
      <p>
        {row.phase || ({ code: '仅代码', compatible: '兼容更新', migrate: '已迁移', irreversible: '不可逆迁移' } as Data)[row.mode] || '当前数据兼容性未知'}
      </p>
      {versions && (
        <>
          <div className='op-fields'>
            {row.git && (
              <label>
                目标分支
                <select disabled={loading || checking} value={versions.branch} onChange={e => inspect(e.currentTarget.value)}>
                  {!versions.branch && (
                    <option value='' disabled>
                      请选择分支
                    </option>
                  )}
                  {versions.branches.map((b: string) => (
                    <option key={b}>{b}</option>
                  ))}
                </select>
              </label>
            )}
            <label>
              目标版本
              <select
                disabled={checking || loading}
                value={version || versions.versions[0]}
                onChange={e => {
                  allow(false);
                  view({ ...versions, version: e.currentTarget.value });
                }}
              >
                {versions.versions.map((v: string) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <Button
              disabled={locked || loading || !versions.versions.length || (version || versions.versions[0]) === versions.current}
              onClick={() => change(version || versions.versions[0])}
            >
              切换并重载
            </Button>
          </div>
          <label>
            <input type='checkbox' checked={migrate} onChange={() => allow(!migrate)} />
            本次单独切换允许数据迁移（含不可逆操作）
          </label>
          {versions.diff && (
            <details>
              <summary>分支差异 · {versions.diff}</summary>
              {versions.commits.map((c: string) => (
                <p key={c}>{c}</p>
              ))}
            </details>
          )}
        </>
      )}
      <div className='op-fields'>
        <label>
          <input type='checkbox' checked={item.locked} onChange={() => set({ ...item, locked: !item.locked })} />
          锁定版本
        </label>
        <Hour value={item.hour} set={hour => set({ ...item, hour })} />
        <Button
          onClick={() =>
            write(
              { op: 'update-rule', name: item.name, branch: versions?.branch || item.branch, locked: item.locked, hour: item.hour },
              item.hour >= 0 && !item.locked ? '允许定时安装依赖、执行可信构建脚本并热重载此插件。' : undefined
            )
          }
        >
          保存更新策略
        </Button>
      </div>
      {row.history.length > 0 && (
        <details>
          <summary>历史版本 · {row.history.length}</summary>
          {row.history.map((v: string, i: number) => (
            <p key={i}>
              <Button disabled={locked} onClick={() => change(v, true)}>
                回退
              </Button>{' '}
              {v}
            </p>
          ))}
        </details>
      )}
    </Card>
  );
}
const selectors = { platform: '平台', botId: '机器人账号', channelId: '群聊或频道', userId: '用户' };
function Selector({ value, set, probe = false }: { probe?: boolean; value: Data; set: (v: Data) => void }) {
  const change = (k: string, v: string) => {
    const next = { ...value };
    if (v) next[k] = v;
    else delete next[k];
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
function Scope({ data, read, write }: Context) {
  const [row, pick] = useState<Data>(data.items[0]);
  const [access, set] = useState<Data>(row?.access || {});
  const [target, choose] = useState<Data>({ scope: 'channel' });
  const [verdict, show] = useState<Data>();
  const probeId = useRef(0);
  if (!row) return <Card>请先在应用管理中配置插件</Card>;
  return (
    <Card>
      <label>
        选择插件
        <select
          value={row.name}
          onChange={e => {
            const next = data.items.find((a: Data) => a.name === e.currentTarget.value);
            probeId.current++;
            pick(next);
            set(next.access);
            show(undefined);
          }}
        >
          {data.items.map((a: Data) => (
            <option key={a.name}>{a.name}</option>
          ))}
        </select>
      </label>
      <p>留空的条件不限。指定群聊时必须同时填写平台。空白允许名单会拒绝全部消息。</p>
      {['deny', 'allow'].map(k => {
        const rows: Data[] = access[k] || [];
        return (
          <div key={k} className='op-block'>
            <div className='row'>
              <h2>
                {k === 'allow' ? '允许名单' : '拒绝名单'} · {rows.length}
              </h2>
              <Button onClick={() => set({ ...access, [k]: [...rows, {}] })}>添加{k === 'allow' ? '允许' : '拒绝'}规则</Button>
              {access[k] && (
                <Button
                  onClick={() => {
                    const next = { ...access };
                    delete next[k];
                    set(next);
                  }}
                >
                  移除名单
                </Button>
              )}
            </div>
            {!rows.length && <p>{access[k] && k === 'allow' ? '拒绝全部' : '未限制'}</p>}
            {rows.map((value, i) => (
              <div key={i}>
                <Selector value={value} set={v => set({ ...access, [k]: rows.map((r, j) => (j === i ? v : r)) })} />
                <Button onClick={() => set({ ...access, [k]: rows.filter((_, j) => i !== j) })}>删除此行</Button>
              </div>
            ))}
          </div>
        );
      })}
      <Button
        onClick={() =>
          write({ op: 'scope', name: row.name, access: Object.keys(access).length ? access : null }, '保存 ' + row.name + ' 的作用范围并立即生效？')
        }
      >
        保存作用范围
      </Button>
      <h2>验证已生效规则</h2>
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
        onClick={async () => {
          const id = ++probeId.current;
          const value = await read({ page: 'probe', name: row.name, target });
          if (id === probeId.current) show(value);
        }}
      >
        测试范围
      </Button>
      {verdict && (
        <p role='status'>
          {verdict.allowed ? '允许' : '拒绝'} · {verdict.rule}
        </p>
      )}
    </Card>
  );
}
const permissionLists = { users: '允许用户', deniedUsers: '拒绝用户', platforms: '平台', bots: '账号', channels: '允许群聊', deniedChannels: '拒绝群聊' };
function Commands({ data, read, write }: Context) {
  const [rows, set] = useState<Data[]>(data as Data[]);
  const [text, edit] = useState('');
  const [filter, search] = useState('');
  const [selected, pick] = useState<Data>();
  const [permission, permit] = useState<Data>({});
  const [only, toggle] = useState(false);
  const visible = rows.filter(r => (!only || r.conflict) && [r.app, r.trigger, r.alias].join(' ').includes(filter));
  return (
    <>
      <Card>
        <div className='row'>
          <h2>指令目录 · {visible.length}</h2>
          <label>
            <input type='checkbox' checked={only} onChange={() => toggle(!only)} />
            仅看同名冲突
          </label>
        </div>
        <div className='op-fields'>
          <label>
            搜索指令或插件
            <Input value={filter} onInput={e => search(e.currentTarget.value)} />
          </label>
          <label>
            测试文本
            <Input value={text} onInput={e => edit(e.currentTarget.value)} />
          </label>
          <Button
            onClick={async () => {
              const next = await read({ page: 'commands', text });
              if (next) set(next.filter((r: Data) => !text || r.matched));
            }}
          >
            测试匹配
          </Button>
        </div>
        <p>仅比较文本候选，权限、前缀、动态处理器和中间件可能改变实际结果。清空测试文本后再测可恢复目录。</p>
        {!visible.length && <p>没有匹配的已注册指令</p>}
        {visible.map((r, i) => (
          <div className='op-block' key={r.id + i}>
            <div className='row'>
              <b>
                {i + 1}. {r.trigger} {r.alias && ' / ' + r.alias}
              </b>
              <span>
                {r.app} · {r.kind} · 优先级 {r.priority} {r.conflict ? ' · 冲突' : ''} {r.permission?.enabled === false ? ' · 已禁用' : ''}
              </span>
              <Button
                onClick={() => {
                  pick(r);
                  permit(
                    r.permission || {
                      enabled: true,
                      scope: 'all',
                      master: false,
                      mention: false,
                      ...Object.fromEntries(Object.keys(permissionLists).map(k => [k, []]))
                    }
                  );
                }}
              >
                管理指令
              </Button>
            </div>
            <small>
              调用 {r.stats?.calls ?? 0} · 成功率 {r.stats?.calls ? r.stats.success + '%' : '—'} · 平均 {r.stats?.avg ?? 0} ms · 拒绝 {r.stats?.denied ?? 0}
            </small>
            {selected && selected.id === r.id ? (
              <div>
                <div className='op-fields'>
                  {Object.entries({ priority: '优先级（高值优先）', cooldown: '冷却毫秒', alias: '别名' }).map(([k, label]) => (
                    <label key={k}>
                      {label}
                      <Input
                        type={k === 'alias' ? 'text' : 'number'}
                        disabled={k === 'alias' && r.kind === '正则'}
                        value={selected[k]}
                        onInput={e => pick({ ...selected, [k]: k === 'alias' ? e.currentTarget.value : +e.currentTarget.value })}
                      />
                    </label>
                  ))}
                  <label>
                    会话
                    <select value={permission.scope} onChange={e => permit({ ...permission, scope: e.currentTarget.value })}>
                      <option value='all'>不限</option>
                      <option value='channel'>群聊</option>
                      <option value='private'>私聊</option>
                    </select>
                  </label>
                  {Object.entries({ enabled: '允许执行', master: '仅主人', mention: '需要提及' }).map(([k, v]) => (
                    <label key={k}>
                      <input type='checkbox' checked={permission[k]} onChange={() => permit({ ...permission, [k]: !permission[k] })} />
                      {v}
                    </label>
                  ))}
                  {Object.entries(permissionLists).map(([k, v]) => (
                    <label key={k}>
                      {v}（逗号分隔）
                      <Input value={permission[k].join(',')} onInput={e => permit({ ...permission, [k]: e.currentTarget.value.split(/[,，]/) })} />
                    </label>
                  ))}
                </div>
                <Button
                  onClick={() =>
                    write({
                      op: 'command',
                      id: r.id,
                      alias: selected.alias,
                      priority: selected.priority,
                      cooldown: selected.cooldown,
                      permission: {
                        ...permission,
                        ...Object.fromEntries(Object.keys(permissionLists).map(k => [k, permission[k].map((v: string) => v.trim()).filter(Boolean)]))
                      }
                    })
                  }
                >
                  保存指令
                </Button>
                <Button onClick={() => pick(undefined)}>取消编辑</Button>
              </div>
            ) : null}
          </div>
        ))}
      </Card>
    </>
  );
}
function Backups({ data, write, read }: Context) {
  const [hour, set] = useState<number>(data.hour);
  const [diff, show] = useState<{ id: string; rows: Data[] }>();
  return (
    <Card>
      <div className='row'>
        <h2>配置备份 · {data.items.length}</h2>
        <Button onClick={() => write({ op: 'backup' })}>立即备份</Button>
      </div>
      <div className='op-fields'>
        <Hour value={hour} set={set} />
        <Button onClick={() => write({ op: 'backup-hour', hour })}>保存定时备份</Button>
      </div>
      {data.items.map((r: Data) => (
        <div className='op-block' key={r.id}>
          <div className='row'>
            <b>{stamp(r.time)}</b>
            <span>
              {r.action} · {r.actor}
            </span>
            <Button
              onClick={async () => {
                const rows = await read({ page: 'diff', id: r.id });
                if (rows) show({ id: r.id, rows });
              }}
            >
              对比当前配置
            </Button>
          </div>
          {diff?.id === r.id && diff && (
            <>
              {diff.rows.map((d: Data) => (
                <div key={JSON.stringify(d.path)} className='row'>
                  <span>
                    {d.path.join(' / ')} · {d.now} → {d.saved} · {d.effect}
                  </span>
                  <Button onClick={() => write({ op: 'restore', id: r.id, path: d.path }, '仅恢复 ' + d.path.join(' / ') + '？')}>恢复此项</Button>
                </div>
              ))}
              {diff.rows.length ? (
                <Button onClick={() => write({ op: 'restore', id: r.id }, '恢复全部有效配置？端口等设置需重启生效。')}>整体恢复</Button>
              ) : (
                <p>内容一致</p>
              )}
            </>
          )}
        </div>
      ))}
    </Card>
  );
}
type Field = [string, string, 'check' | 'time' | 'text' | 'secret' | 'number'];
function Rules({ fields, rule, set }: { fields: Field[]; rule: Data; set: (value: Data) => void }) {
  return (
    <div className='op-fields'>
      {fields.map(([key, label, type]) => {
        const value = rule[key];
        const update = (v: unknown) => set({ ...rule, [key]: v });
        if (type === 'check')
          return (
            <label key={key}>
              <input type='checkbox' checked={value} onChange={() => update(!value)} />
              {label}
            </label>
          );
        if (type === 'time')
          return (
            <label key={key}>
              {label}
              <Input
                type='datetime-local'
                value={value ? new Date(value - new Date(value).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ''}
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
              value={value}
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
  ['protectUpdates', '观察期异常自动回退兼容版本，否则暂停', 'check'],
  ['webhook', 'Webhook 地址', 'secret'],
  ['clear', '清除已存 Webhook', 'check'],
  ['bot', '发送机器人账号', 'text'],
  ['destination', '目标用户或群号', 'text'],
  ['channel', '发送至群聊', 'check']
];
const initial = (fields: Field[], value: Data) => ({
  ...Object.fromEntries(fields.map(([k, , type]) => [k, type === 'check' ? false : type === 'number' || type === 'time' ? 0 : ''])),
  ...value
});
function Traffic({ data, write }: Context) {
  const [rule, set] = useState<Data>(() => initial([...maintenance, ...traffic], data.rule));
  return (
    <Card>
      <h2>维护模式 · {data.active ? '生效中' : '未生效'}</h2>
      <Rules fields={maintenance} rule={rule} set={set} />
      <h2>消息流量 · 当前积压 {data.window.pending}</h2>
      <p>平台、账号和主人豁免作用于接收策略。插件名限定维护和并发。队列与发送间隔作用于全部账号。</p>
      <Rules fields={traffic} rule={rule} set={set} />
      <Button onClick={() => write({ op: 'traffic', rule }, '确认立即应用维护和流量规则？')}>保存流量策略</Button>
    </Card>
  );
}
function Alerts({ data, write }: Context) {
  const [rule, set] = useState<Data>(() => initial([...thresholds, ...actions], data.rule));
  return (
    <>
      <Card>
        <h2>告警阈值</h2>
        <Rules fields={thresholds} rule={rule} set={set} />
        <h2>自动恢复与通知</h2>
        <p>暂停仅影响当前运行实例。{rule.configured ? '已保存 Webhook，留空保留。' : '未配置 Webhook。'}未选群聊时按私聊发送。</p>
        <Rules fields={actions} rule={rule} set={set} />
        <Button onClick={() => write({ op: 'alerts', rule }, '达到阈值时会执行选中的恢复操作，并向配置的目标发送通知。确认保存？')}>保存告警规则</Button>
      </Card>
      <Card>
        <h2>最近告警 · {data.events.length}</h2>
        {data.events.map((r: Data, i: number) => (
          <p key={i}>
            {stamp(r.time)} · {r.text} · {r.result}
          </p>
        ))}
      </Card>
    </>
  );
}
function Tasks({ data, write }: Context) {
  const [query, filter] = useState('');
  const [timeouts, edit] = useState<Data>({});
  const rows = [...data.tasks, ...data.completed].filter(r => [r.appName, r.id, r.type].join(' ').includes(query));
  return (
    <Card>
      <div className='row'>
        <h2>调度任务 · {rows.length}</h2>
        <Input aria-label='筛选任务' placeholder='插件或任务编号' value={query} onInput={e => filter(e.currentTarget.value)} />
      </div>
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
            )}
            <details>
              <summary>执行历史 · {r.history.length}</summary>
              {r.history.map((h: Data, i: number) => (
                <p key={i}>
                  {stamp(h.start)} · {h.outcome} · {h.elapsed} ms {h.reason}
                </p>
              ))}
            </details>
          </div>
        );
      })}
    </Card>
  );
}

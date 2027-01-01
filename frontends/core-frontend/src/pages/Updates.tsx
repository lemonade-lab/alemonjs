import { Task, Dialog } from './shared';
import './editor.scss';
import { Empty } from '@/components/ui/empty-icon';
import { useNavigation } from './navigation';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useState } from 'preact/hooks';
import { Download } from 'lucide-preact';
import type { Inspection, UpdateRow } from './operationTypes';
import { Hour, withoutKey, type Context } from './operationShared';
type Checked = Inspection & { version: string };
function Recovery({ data, write }: Pick<Context<'updates'>, 'data' | 'write'>) {
  const health = data.health;
  return (
    <>
      {health.reason && <p className='failure-info'>{health.reason}</p>}
      <div className='data-list'>
        {data.items.map(r => (
          <div key={r.name} className='op-block'>
            {r.name} · {r.phase || r.current || '本地版本'}
            {r.canRestore && !r.phase && (
              <Button disabled={r.locked} onClick={() => write({ op: 'safe-rollback', name: r.name }, '仅切换上次版本指针，恢复启动前不会执行插件。')}>
                回退上一版
              </Button>
            )}
          </div>
        ))}
      </div>
      {health.guarded ? (
        <Button onClick={() => write({ op: 'resume-service' }, '退出安全模式并重启，连接将断开，请重新登录。')}>恢复正常启动</Button>
      ) : (
        <p>修复后停止安全进程，按原方式启动。</p>
      )}
    </>
  );
}
export default function Updates(ctx: Context<'updates'>) {
  const { data, write } = ctx;
  const [selected, select] = useState<string[]>([]);
  const [checks, setChecks] = useState<Record<string, Checked>>({});
  const [checking, setChecking] = useState(false);
  const { page, open } = useNavigation();
  const health = data.health;
  if (page === 23)
    return (
      <Card>
        <h2>{health?.safe ? '安全模式 · 业务暂停' : '当前未启用安全模式'}</h2>
        <p>{health?.safe ? '第三方插件、平台和业务任务未启动。请先排查异常应用。' : '服务没有进入安全模式，可使用下方入口排查问题。'}</p>
        <div className='page-links'>
          {[
            [18, '异常应用'],
            [7, '实时日志'],
            [13, '配置历史'],
            [10, '更新中心']
          ].map(([i, label]) => (
            <Button key={i} onClick={() => open(+i)}>
              {label}
            </Button>
          ))}
        </div>
        {health?.safe && <Recovery data={data} write={write} />}
      </Card>
    );
  if (health?.safe)
    return (
      <Card>
        <h2>安全模式 · 业务暂停</h2>
        <Button onClick={() => open(23)}>进入安全模式排查</Button>
      </Card>
    );
  async function checkAll() {
    setChecking(true);
    try {
      for (const name of selected) {
        const branch = checks[name]?.branch;
        setChecks(prev => withoutKey(prev, name));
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
          <Task title={'运行健康 · ' + (health.ready ? '已就绪' : '未就绪') + ' · ' + health.tasks + ' 个任务'}>
            <div className='data-list'>
              <p>
                心跳延迟 {health.delay} ms · {health.guarded ? '独立守护' : '常规启动'}
              </p>
              {health.resources.map(r => (
                <p key={r.name}>
                  {r.name} · 已登记 {r.count} · 已释放 {r.released} · 残留 {r.residual} {r.kinds.join(' / ')}
                </p>
              ))}
              {health.handover.map(r => (
                <p key={r.name}>
                  {r.name} · 等待 {r.pending} · 已分发 {r.dispatched} · 过期 {r.expired} · 拒绝 {r.rejected}
                </p>
              ))}
            </div>
          </Task>
        )}
        {!data.items.length && <Empty icon={Download}>暂无市场插件或独立 Git 插件</Empty>}
        {!!(data.observations?.length || data.results.length) && (
          <Task title='更新记录'>
            <div className='data-list'>
              {' '}
              {data.observations?.map(r => (
                <p key={r.name}>
                  {r.name} · {r.state} · 调用 {r.calls} · 失败 {r.failed} · 平均 {r.avg} ms
                </p>
              ))}
              {data.results.map(r => (
                <p key={r.name}>
                  {r.name} · {r.result}
                </p>
              ))}
            </div>
          </Task>
        )}
      </Card>
      <div className='data-list'>
        {data.items.map(row => (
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
      </div>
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
}: Context<'updates'> & { view: (v: Checked) => void; checking: boolean; row: UpdateRow; checked: boolean; toggle: () => void; info?: Checked }) {
  const [opened, show] = useState(false);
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
        show(true);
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
        {row.phase ||
          ({ code: '仅代码', compatible: '兼容更新', migrate: '已迁移', irreversible: '不可逆迁移' } as Record<string, string>)[row.mode ?? ''] ||
          '当前数据兼容性未知'}
      </p>
      <Button disabled={!versions || loading || checking} onClick={() => show(true)}>
        版本详情
      </Button>
      {opened && versions && (
        <Dialog
          title={row.name}
          close={() => {
            show(false);
            allow(false);
          }}
        >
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
            <Task title={'分支差异 · ' + versions.diff}>
              <div className='data-list'>
                {versions.commits.map((c: string) => (
                  <p key={c}>{c}</p>
                ))}
              </div>
            </Task>
          )}
        </Dialog>
      )}
      <Task title='更新策略'>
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
      </Task>
      {row.history.length > 0 && (
        <Task title={'历史版本 · ' + row.history.length}>
          <div className='data-list'>
            {row.history.map((v: string, i: number) => (
              <p key={i}>
                <Button disabled={locked} onClick={() => change(v, true)}>
                  回退
                </Button>{' '}
                {v}
              </p>
            ))}
          </div>
        </Task>
      )}
    </Card>
  );
}

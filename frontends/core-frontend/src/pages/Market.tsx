import './administration.scss';
import { Summary } from './Summary';
import { Item, ItemContent, ItemActions } from '@/components/ui/item';
import { Alert } from '@/components/ui/alert';
import { DropdownMenu } from '@/components/ui/dropdown-menu';
import { DataTable } from '@/components/ui/data-table';
import { Badge } from '@/components/ui/badge';
import { Empty } from '@/components/ui/empty';
import { FilterBar, SearchInput } from '@/components/ui/input-group';
import { Loading } from '@/components/ui/skeleton';
import { useConfirm } from '@/components/ui/alert-dialog';
import { NativeSelect } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useState, useEffect } from 'preact/hooks';
import { admin } from '../api/console';
import { Dialog, useConsole, Task } from './shared';
import { useVisiblePoll } from './useVisiblePoll';
import type { Listing } from '../../../../packages/alemonjs/src/types/console-market';
import type { Managed } from '../../../../packages/alemonjs/src/types/console-market';
type Detail = { item: Listing; versions: string[]; markdown: string; warning: string };
const labels = { install: '安装', update: '更新', rollback: '回退', uninstall: '卸载' };
type Operation = keyof typeof labels;
type Status = {
  installed: (Managed & { runningVersion?: string; runtimeStatus?: string; checked?: boolean })[];
  operationId?: string;
  target?: string;
  stage: string;
  history: { operationId?: string; name: string; operation: Operation; time: number; outcome: string; phase: string; version: string }[];
};
const show = (v: string) => (/^[a-f0-9]{40}$/.test(v) ? v.slice(0, 10) : v);
const revision = (r: Managed['active']) => (r.version === r.revision ? r.version : r.version + ' (' + show(r.revision) + ')');
export default function Market({ history }: { history: boolean }) {
  const ask = useConfirm();
  const { token, save, busy, state } = useConsole();
  const [items, list] = useState<Listing[]>([]),
    [status, set] = useState<Status>({ installed: [], stage: '', history: [] }),
    [detail, open] = useState<Detail>(),
    [version, choose] = useState(''),
    [query, search] = useState(''),
    [error, fail] = useState(''),
    [loading, wait] = useState(''),
    [filter, select] = useState(''),
    [category, setCategory] = useState(''),
    [unchecked, missed] = useState<string[]>([]),
    [updates, mark] = useState<Record<string, string>>();
  const api = <T,>(name: string, body: object = {}) => admin<T>(token, name, '', body);
  async function refresh() {
    try {
      set(await api<Status>('package-status'));
    } catch (e) {
      fail(String(e));
    }
  }
  useVisiblePoll(busy || !!status.stage, 1200, refresh);
  async function load(force = false) {
    fail('');
    mark(undefined);
    missed([]);
    wait(history ? '正在读取安装记录…' : '正在读取官网市场…');
    await refresh();
    try {
      if (!history) list(await api<Listing[]>('catalog', { refresh: force }));
    } catch (e) {
      fail(String(e));
    } finally {
      wait('');
    }
  }
  useEffect(() => {
    void load();
  }, []);
  async function inspect(id: string) {
    wait('正在获取版本与说明…');
    fail('');
    try {
      const d = await api<Detail>('details', { id });
      open(d);
      choose(d.versions[0] || '');
    } catch (e) {
      fail(String(e));
    } finally {
      wait('');
    }
  }
  async function checkUpdates() {
    fail('');
    const found: Record<string, string> = {};
    const failed: string[] = [];
    missed([]);
    mark(undefined);
    for (const [i, app] of status.installed.entries()) {
      wait('检查 ' + (i + 1) + ' / ' + status.installed.length + ' · ' + app.name);
      try {
        const d = await api<Detail>('details', { id: app.id });
        if (!d.versions.length) throw Error();
        if (d.versions[0] !== app.active.revision) found[app.id] = d.versions[0];
      } catch {
        failed.push(app.name);
      }
    }
    missed(failed);
    mark(found);
    wait('');
    select('updates');
  }
  async function change(operation: Operation, id: string, name: string, removeConfig = false) {
    const d = detail?.item;
    const source = d?.installMode === 'git' ? d.repositoryUrl : d?.packageName;
    const installed = status.installed.find(a => a.id === id);
    const transition =
      operation === 'rollback' && installed?.previous
        ? revision(installed.active) + ' → ' + revision(installed.previous)
        : operation === 'update' && installed
        ? revision(installed.active) + ' → ' + show(version)
        : operation === 'install'
        ? show(version)
        : '';
    const note =
      operation === 'uninstall'
        ? removeConfig
          ? '同时移除插件配置。'
          : '保留业务配置。'
        : operation === 'rollback'
        ? '回退仅更换插件版本，不会撤销业务数据变更。'
        : '插件将在机器人进程内执行，Git 源码可能执行构建脚本。只安装可信代码。';
    if (
      !(await ask({
        title: labels[operation] + '应用',
        action: labels[operation],
        description: [name, transition, note].filter(Boolean).join('\n'),
        destructive: operation === 'uninstall' || operation === 'rollback'
      }))
    )
      return;
    if (await save('manage', { operation, id, version, source, removeConfig })) {
      open(undefined);
      mark(undefined);
      missed([]);
      select('');
    }
    await refresh();
  }
  const old = status.installed.find(x => x.id === detail?.item.id);
  const visible = items.filter(
    x =>
      (!category || x.subtype === category) &&
      (!filter || (filter === 'installed' ? status.installed.some(a => a.id === x.id) : updates?.[x.id])) &&
      [x.name, x.description, x.ownerLogin, x.packageName].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  );
  const records = status.history.filter(
    h =>
      (!filter || h.operation === filter) && [h.operationId, h.name, h.version, h.outcome, h.phase].join(' ').toLowerCase().includes(query.trim().toLowerCase())
  );
  const disabled = busy || !!loading || !!status.stage;
  const progress = (
    <>
      {(loading || status.stage) && <Loading>{[status.stage || loading, status.target, status.operationId].filter(Boolean).join(' · ')}</Loading>}
      {error && <Alert variant='warning'>{error}</Alert>}
    </>
  );
  const installedList = (
    <Card>
      <div className='row'>
        <h2>市场安装 · {status.installed.length}</h2>
        <div className='actions'>
          <Button disabled={disabled} onClick={() => load(true)}>
            刷新
          </Button>
        </div>
      </div>
      {progress}
      <div className='data-list'>
        {status.installed.map(a => (
          <Item key={a.id}>
            <ItemContent>
              <b>{a.name}</b> · {revision(a.active)}
              <p>{a.source}</p>
              <p>
                安装版本 {a.active.version} · 运行版本 {a.runningVersion ?? '未确认'} ·{' '}
                {a.checked ? '启动业务检查通过' : a.runtimeStatus === 'ready' ? '框架就绪' : '未就绪'}
              </p>
            </ItemContent>
            <ItemActions>
              <Button disabled={disabled} onClick={() => inspect(a.id)}>
                选择版本
              </Button>
              {a.previous && (
                <Button disabled={disabled} onClick={() => change('rollback', a.id, a.name)}>
                  回退到 {revision(a.previous)}
                </Button>
              )}
              <DropdownMenu
                label={a.name + ' 卸载选项'}
                disabled={disabled}
                items={[
                  { label: '卸载并保留配置', danger: true, onSelect: () => change('uninstall', a.id, a.name) },
                  { label: '卸载并清除配置', danger: true, onSelect: () => change('uninstall', a.id, a.name, true) }
                ]}
              />
            </ItemActions>
          </Item>
        ))}
      </div>
      <p>仅管理从市场安装的插件。手动安装的插件仍可在「应用管理」中启停和重载。</p>
    </Card>
  );
  return (
    <>
      <div className='actions'>
        <Task title={'已安装 · ' + status.installed.length}>{installedList}</Task>
        {!history && !!status.installed.length && (
          <Button disabled={disabled} onClick={checkUpdates}>
            检查更新
          </Button>
        )}
      </div>
      {history ? (
        <Card>
          <div className='row toolbar'>
            <h2>最近操作</h2>
            <FilterBar
              active={!!filter}
              reset={() => {
                search('');
                select('');
              }}
            >
              <SearchInput placeholder='搜索应用、版本或结果' value={query} onValueChange={search} />
              <NativeSelect aria-label='操作类型' value={filter} onChange={e => select(e.currentTarget.value)}>
                <option value=''>全部操作</option>
                {Object.entries(labels).map(([key, title]) => (
                  <option key={key} value={key}>
                    {title}
                  </option>
                ))}
              </NativeSelect>
            </FilterBar>
          </div>
          <Summary
            values={{
              操作记录: records.length,
              成功: records.filter(r => r.outcome === '成功').length,
              失败: records.filter(r => r.outcome === '失败').length
            }}
          />
          {!status.history.length ? (
            <Empty>暂无安装记录</Empty>
          ) : (
            <DataTable
              columnDialog={Task}
              label='最近操作'
              rows={records}
              filterKey={JSON.stringify([query, filter])}
              columns={[
                {
                  label: '应用与版本',
                  value: h => h.name + ' ' + h.version,
                  render: h => (
                    <>
                      <b>{h.name}</b>
                      <p>{h.version}</p>
                    </>
                  )
                },
                { label: '操作', value: h => labels[h.operation] },
                {
                  label: '结果',
                  value: h => h.outcome,
                  render: h => (
                    <>
                      {h.outcome}
                      <p>{h.phase}</p>
                      {h.operationId && <small style={{ overflowWrap: 'anywhere' }}>{h.operationId}</small>}
                    </>
                  )
                },
                { label: '时间', value: h => h.time, render: h => new Date(h.time).toLocaleString() }
              ]}
            />
          )}
        </Card>
      ) : (
        <>
          <FilterBar
            active={!!(filter || category)}
            reset={() => {
              search('');
              select('');
              setCategory('');
            }}
          >
            <SearchInput placeholder='搜索插件、作者或包名' value={query} onValueChange={search} />
            <NativeSelect aria-label='安装状态' value={filter} onChange={e => select(e.currentTarget.value)}>
              <option value=''>全部状态</option>
              <option value='installed'>市场已安装</option>
              <option value='updates'>版本有变化</option>
            </NativeSelect>
            <NativeSelect aria-label='分类' value={category} onChange={e => setCategory(e.currentTarget.value)}>
              <option value=''>全部分类</option>
              {[...new Set(items.map(x => x.subtype))].map(x => (
                <option value={x}>{x}</option>
              ))}
            </NativeSelect>
          </FilterBar>
          {filter === 'updates' && !loading && !error && (
            <p role='status'>
              {!status.installed.length
                ? '暂无市场安装的应用'
                : !updates
                ? '尚未检查更新，请先点击“检查更新”'
                : '已检查 ' +
                  (status.installed.length - unchecked.length) +
                  ' / ' +
                  status.installed.length +
                  ' 个应用，' +
                  Object.keys(updates).length +
                  ' 个版本有变化'}
              {updates && (query.trim() || category) && (
                <Button
                  variant='link'
                  onClick={() => {
                    search('');
                    setCategory('');
                  }}
                >
                  查看全部变化
                </Button>
              )}
            </p>
          )}
          {!!unchecked.length && <Alert variant='warning'>未能检查 {unchecked.join('、')}，请重试。</Alert>}
          {!visible.length && !loading && !error && (filter !== 'updates' || (updates && Object.keys(updates).length > 0)) && (
            <Empty>{filter === 'updates' && !query.trim() && !category ? '有版本变化的应用未列入当前市场目录，请从安装列表查看' : '没有匹配的应用'}</Empty>
          )}
          {!!items.length && (
            <div className='row mb-3'>
              <h2>市场目录</h2>
              <small role='status'>
                显示 {visible.length} / {items.length} 个应用
              </small>
            </div>
          )}
          <div className='opsGrid data-list'>
            {visible.map(x => (
              <Card key={x.id} className='flex flex-col gap-3'>
                <div className='row'>
                  <Badge variant='outline'>{x.subtype || '应用'}</Badge>
                  {status.installed.some(app => app.id === x.id) && <Badge variant='success'>已安装</Badge>}
                </div>
                <div className='actions'>
                  <Badge variant='secondary'>{x.installMode.toUpperCase()}</Badge>
                  <small>{x.ownerLogin}</small>
                </div>
                <h3 className='m-0'>{x.name}</h3>
                <p className='flex-1'>{x.description}</p>
                <Button disabled={disabled} onClick={() => inspect(x.id)}>
                  {updates?.[x.id] ? '查看版本变化 ' + show(updates[x.id]) : '查看详情'} ↗
                </Button>
              </Card>
            ))}
          </div>
        </>
      )}

      {detail && (
        <Dialog title={detail.item.name} close={() => open(undefined)}>
          <p>{detail.item.description}</p>
          <a href={detail.item.repositoryUrl} target='_blank' rel='noreferrer'>
            {detail.item.repositoryUrl}
          </a>
          <p>{detail.item.packageName || detail.item.subtype} · 仅支持提供 ALemonJS 插件入口的包，普通开发库无法启用。</p>
          {detail.warning && <Alert variant='warning'>{detail.warning}</Alert>}
          {progress}
          {old && (
            <p>
              当前版本 · {old.active.version}
              {'\u3000'}所选版本 · {show(version)}
            </p>
          )}
          <div className='row'>
            <NativeSelect aria-label='选择版本' value={version} onChange={e => choose(e.currentTarget.value)}>
              {detail.versions.map((v, i) => (
                <option value={v}>
                  {i === 0 ? '最新 · ' : ''}
                  {show(v)}
                </option>
              ))}
            </NativeSelect>
            <Button
              variant='default'
              disabled={disabled || !version || old?.active.revision === version || (!old && state.apps.some(a => a.name === detail.item.packageName))}
              onClick={() => change(old ? 'update' : 'install', detail.item.id, detail.item.name)}
            >
              {old?.active.revision === version ? '当前版本' : old ? '更新到所选版本' : '安装并启用'}
            </Button>
          </div>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{detail.markdown}</pre>
        </Dialog>
      )}
    </>
  );
}

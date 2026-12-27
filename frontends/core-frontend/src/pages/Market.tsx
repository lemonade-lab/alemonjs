import { useState, useEffect } from 'preact/hooks';
import { admin } from '../api/console';
import { Dialog, useConsole } from './shared';
import { useVisiblePoll } from './useVisiblePoll';
import type { Listing } from '../../../../packages/alemonjs/src/types/console-market';
import type { Managed } from '../../../../packages/alemonjs/src/types/console-market';
type Detail = { item: Listing; versions: string[]; markdown: string; warning: string };
const labels = { install: '安装', update: '更新', rollback: '回退', uninstall: '卸载' };
type Operation = keyof typeof labels;
type Status = {
  installed: Managed[];
  stage: string;
  history: { name: string; operation: Operation; time: number; outcome: string; phase: string; version: string }[];
};
const show = (v: string) => (/^[a-f0-9]{40}$/.test(v) ? v.slice(0, 10) : v);
export default function Market({ history }: { history: boolean }) {
  const { token, save, busy, state } = useConsole();
  const [items, list] = useState<Listing[]>([]),
    [status, set] = useState<Status>({ installed: [], stage: '', history: [] }),
    [detail, open] = useState<Detail>(),
    [version, choose] = useState(''),
    [query, search] = useState(''),
    [error, fail] = useState(''),
    [loading, wait] = useState(''),
    [filter, select] = useState(''),
    [updates, mark] = useState<Record<string, string>>({});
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
    wait('正在读取官网市场…');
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
    for (const app of status.installed) {
      wait('检查 ' + app.name);
      try {
        const d = await api<Detail>('details', { id: app.id });
        if (!d.versions.length) throw Error();
        if (d.versions[0] !== app.active.revision) found[app.id] = d.versions[0];
      } catch {
        fail('部分仓库无法检查，请查看应用详情。');
      }
    }
    mark(found);
    wait('');
    select('updates');
  }
  async function change(operation: Operation, id: string, name: string, removeConfig = false) {
    const d = detail?.item;
    const source = d?.installMode === 'git' ? d.repositoryUrl : d?.packageName;
    const note =
      operation === 'uninstall'
        ? removeConfig
          ? '同时移除插件配置。'
          : '保留业务配置。'
        : '插件将在机器人进程内执行，Git 源码可能执行构建脚本。只安装可信代码。版本回退不会撤销业务数据变更。';
    if (!confirm('确认' + labels[operation] + ' ' + name + '？\n' + note)) return;
    if (await save('manage', { operation, id, version, source, removeConfig })) {
      open(undefined);
      mark({});
      select('');
    }
    await refresh();
  }
  const old = status.installed.find(x => x.id === detail?.item.id);
  const visible = items.filter(
    x =>
      (!filter || (filter === 'installed' ? status.installed.some(a => a.id === x.id) : filter === 'updates' ? updates[x.id] : x.subtype === filter)) &&
      [x.name, x.description, x.ownerLogin, x.packageName].join(' ').toLowerCase().includes(query.toLowerCase())
  );
  const disabled = busy || !!loading || !!status.stage;
  const progress = (
    <>
      {(loading || status.stage) && <p role='status'>{loading || status.stage}…</p>}
      {error && <p className='warn'>{error}</p>}
    </>
  );
  return (
    <>
      <section className='card'>
        <div className='row'>
          <h2>市场安装 · {status.installed.length}</h2>
          <div className='actions'>
            <button disabled={disabled} onClick={() => load(true)}>
              刷新
            </button>
            {!history && !!status.installed.length && (
              <button disabled={disabled} onClick={checkUpdates}>
                检查更新
              </button>
            )}
          </div>
        </div>
        {progress}
        {status.installed.map(a => (
          <div className='row item'>
            <div>
              <b>{a.name}</b> · {a.active.version} <small>{show(a.active.revision)}</small>
              <p>{a.source}</p>
            </div>
            <div className='actions'>
              <button disabled={disabled} onClick={() => inspect(a.id)}>
                选择版本
              </button>
              {a.previous && (
                <button disabled={disabled} onClick={() => change('rollback', a.id, a.name)}>
                  回退到 {a.previous.version} · {show(a.previous.revision)}
                </button>
              )}
              <button disabled={disabled} onClick={() => change('uninstall', a.id, a.name)}>
                卸载
              </button>
              <button disabled={disabled} onClick={() => change('uninstall', a.id, a.name, true)}>
                卸载并清除配置
              </button>
            </div>
          </div>
        ))}
        <p>仅管理从市场安装的插件。手动安装的插件仍可在「应用管理」中启停和重载。</p>
      </section>
      {history ? (
        <section className='card'>
          <h2>最近操作</h2>
          {!status.history.length && <p>暂无安装记录</p>}
          {status.history.map(h => (
            <div className='row item'>
              <b>
                {h.name} · {h.version}
              </b>
              <small>
                {new Date(h.time).toLocaleString()} · {labels[h.operation]}
                {h.outcome} · {h.phase}
              </small>
            </div>
          ))}
        </section>
      ) : (
        <>
          <div className='row toolbar'>
            <input type='search' placeholder='搜索插件、作者或包名' value={query} onInput={e => search(e.currentTarget.value)} />
            <select aria-label='分类' value={filter} onChange={e => select(e.currentTarget.value)}>
              <option value=''>全部分类</option>
              <option value='installed'>市场已安装</option>
              <option value='updates'>版本有变化</option>
              {[...new Set(items.map(x => x.subtype))].map(x => (
                <option value={x}>{x}</option>
              ))}
            </select>
          </div>
          {!visible.length && !loading && !error && <p>没有匹配的应用</p>}
          <div className='opsGrid'>
            {visible.map(x => (
              <section className='card' key={x.id}>
                <small>
                  {x.installMode.toUpperCase()} · {x.ownerLogin}
                </small>
                <h3>{x.name}</h3>
                <p>{x.description}</p>
                <button disabled={disabled} onClick={() => inspect(x.id)}>
                  {updates[x.id] ? '查看新版本 ' + show(updates[x.id]) : '查看详情'} ↗
                </button>
              </section>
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
          {detail.warning && <p className='warn'>{detail.warning}</p>}
          {progress}
          <div className='row'>
            <select aria-label='选择版本' value={version} onChange={e => choose(e.currentTarget.value)}>
              {detail.versions.map((v, i) => (
                <option value={v}>
                  {i === 0 ? '最新 · ' : ''}
                  {show(v)}
                </option>
              ))}
            </select>
            <button
              className='primary'
              disabled={disabled || !version || old?.active.revision === version || (!old && state.apps.some(a => a.name === detail.item.packageName))}
              onClick={() => change(old ? 'update' : 'install', detail.item.id, detail.item.name + ' ' + show(version))}
            >
              {old?.active.revision === version ? '当前版本' : old ? '更新到所选版本' : '安装并启用'}
            </button>
          </div>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{detail.markdown}</pre>
        </Dialog>
      )}
    </>
  );
}

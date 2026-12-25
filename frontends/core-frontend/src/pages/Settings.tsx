import { ConfigTransfer } from './ConfigTransfer';
import { useState } from 'preact/hooks';
import type { Plugin, Value } from '@/api/console';
import type { RuntimeApp } from '@/api/runtime';
import { Dialog, useConsole } from './shared';

export function Settings({ scope, select }: { scope: string; select: (name: string) => void }) {
  const { state, busy, save } = useConsole();
  const [changes, set] = useState<Record<string, Value>>({});
  const [tab, switchTab] = useState(0);
  const count = Object.keys(changes).length;
  return (
    <section className='card'>
      <div className='actions'>
        {['基础服务', '消息处理', '事件开关', '配置文件管理'].map((name, i) => (
          <button key={name} aria-pressed={tab === i} className={tab === i ? 'primary' : ''} onClick={() => switchTab(i)}>
            {name}
          </button>
        ))}
      </div>
      <div hidden={tab !== 3}>
        <ConfigTransfer dirty={count > 0} name={state.apps.some(app => app.name === scope) ? scope : ''} select={select} />
      </div>
      {tab !== 3 && (
        <>
          <p>只写入修改项，启动参数优先于文件配置。空白表示沿用默认值。</p>
          {state.fields
            .filter(f => (f.path.startsWith('processor.') ? 1 : f.path.startsWith('disabled_selects.') ? 2 : 0) === tab)
            .map(f => {
              const value = f.path in changes ? changes[f.path] : state.values[f.path];
              const update = (v: Value) => set({ ...changes, [f.path]: v });
              return (
                <div key={f.path} className='row item'>
                  <div>
                    <b>{f.title}</b> <small>{f.restart ? '重启生效' : '即时生效'}</small>
                    <p>{f.hint}</p>
                  </div>
                  {typeof f.initial === 'number' ? (
                    <input
                      aria-label={f.title}
                      type='number'
                      value={String(value ?? '')}
                      placeholder={String(f.initial || '默认')}
                      onInput={e => update(e.currentTarget.value === '' ? null : Number(e.currentTarget.value))}
                    />
                  ) : (
                    <select
                      aria-label={f.title}
                      value={String(value ?? '')}
                      onChange={e => update(e.currentTarget.value === '' ? null : f.options ? e.currentTarget.value : e.currentTarget.value === 'true')}
                    >
                      <option value=''>默认（{typeof f.initial === 'boolean' ? (f.initial ? '开' : '关') : f.initial}）</option>
                      {f.options ? (
                        f.options.map(o => <option key={o}>{o}</option>)
                      ) : (
                        <>
                          <option value='true'>开启</option>
                          <option value='false'>关闭</option>
                        </>
                      )}
                    </select>
                  )}
                </div>
              );
            })}
        </>
      )}
      {(tab !== 3 || count > 0) && (
        <div className='actions footer saveBar'>
          <button disabled={!count || busy} onClick={() => set({})}>
            撤销更改
          </button>
          <button
            className='primary'
            disabled={!count || busy}
            onClick={async () => {
              if (await save('config', changes)) set({});
            }}
          >
            保存配置 · {count}
          </button>
        </div>
      )}
    </section>
  );
}
function Options({ plugin, close }: { plugin: Plugin; close: () => void }) {
  const { busy, save } = useConsole();
  const [business, change] = useState<Record<string, Value>>({});
  const [prefix, setPrefix] = useState(plugin.prefix);
  const [order, setOrder] = useState(String(plugin.order));
  const [mention, setMention] = useState(String(plugin.channelMentionOnly ?? ''));
  return (
    <Dialog title={plugin.name} close={close}>
      <div className='stack'>
        <label>
          加载顺序（小值优先）
          <input type='number' value={order} onInput={e => setOrder(e.currentTarget.value)} />
        </label>
        <label>
          路由指令前缀
          <input placeholder='沿用插件规则' value={prefix} onInput={e => setPrefix(e.currentTarget.value)} />
        </label>
        <label>
          群聊提及策略
          <select value={mention} onChange={e => setMention(e.currentTarget.value)}>
            <option value=''>继承</option>
            <option value='true'>需要 @</option>
            <option value='false'>无需 @</option>
          </select>
        </label>
        {plugin.fields.length > 0 && (
          <>
            <h2>插件业务配置</h2>
            <p>仅保存改动的字段。密钥留空保持原值。若插件未监听配置，请保存后重载。</p>
          </>
        )}
        {plugin.fields.map(f => {
          const v = business[f.key] ?? f.value;
          const update = (value: Value) => {
            const next = { ...business };
            if (value === null || (f.secret && value === '')) delete next[f.key];
            else next[f.key] = value;
            change(next);
          };
          return (
            <label key={f.key}>
              {f.title} {f.required ? '*' : ''}
              {f.type === 'boolean' ? (
                <select value={String(v ?? '')} onChange={e => update(e.currentTarget.value === '' ? null : e.currentTarget.value === 'true')}>
                  <option value=''>沿用原值</option>
                  <option value='true'>开启</option>
                  <option value='false'>关闭</option>
                </select>
              ) : (
                <input
                  autoComplete='off'
                  type={f.secret ? 'password' : f.type === 'number' ? 'number' : 'text'}
                  placeholder={f.key}
                  value={String(v ?? '')}
                  onInput={e => update(f.type === 'number' ? (e.currentTarget.value === '' ? null : Number(e.currentTarget.value)) : e.currentTarget.value)}
                />
              )}
            </label>
          );
        })}
        <button
          className='primary'
          disabled={busy || !order}
          onClick={async () => {
            if (
              await save('plugin', {
                name: plugin.name,
                operation: 'options',
                business,
                options: {
                  ...(Number(order) !== plugin.order ? { order: Number(order) } : {}),
                  ...(prefix !== plugin.prefix ? { prefix } : {}),
                  ...(mention !== String(plugin.channelMentionOnly ?? '') ? { channelMentionOnly: mention === '' ? null : mention === 'true' } : {})
                }
              })
            )
              close();
          }}
        >
          保存插件配置
        </button>
      </div>
    </Dialog>
  );
}
const labels = { discovered: '已发现', loading: '加载中', ready: '运行中', failed: '加载失败', disposed: '已停止' };
export function Apps({ runtime, filter, setFilter }: { runtime: RuntimeApp[]; filter: string; setFilter: (value: string) => void }) {
  const [query, search] = useState('');
  const running = new Map(runtime.map(a => [a.name, a]));
  const { state, busy, save } = useConsole();
  const [selected, select] = useState<Plugin>();
  const names = [...new Set([...runtime.filter(a => a.kind === 'main').map(a => a.name), ...state.apps.map(a => a.name), ...runtime.map(a => a.name)])];
  const matches = names.filter(name => (!filter || (running.get(name)?.status ?? 'off') === filter) && name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <section className='card'>
      <div className='row'>
        <h2>
          应用与插件 · {matches.length}
          {matches.length !== names.length && ' / ' + names.length}
        </h2>
        <div className='actions appFilters'>
          <input type='search' aria-label='搜索应用或插件' placeholder='搜索应用或插件' value={query} onInput={e => search(e.currentTarget.value)} />
          <select aria-label='运行状态' value={filter} onChange={e => setFilter(e.currentTarget.value)}>
            <option value=''>全部状态</option>
            {Object.entries({ ...labels, off: '未加载' }).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          {(filter || query) && (
            <button
              onClick={() => {
                search('');
                setFilter('');
              }}
            >
              重置
            </button>
          )}
        </div>
      </div>
      <p>仅配置中的插件支持启停和重载。停用会同时修改下次启动配置。</p>
      {!matches.length && <p className='empty'>{names.length ? '没有符合筛选条件的应用' : '暂无应用'}</p>}
      {matches.map(name => {
        const app = running.get(name);
        const plugin = app?.kind === 'main' ? undefined : state.apps.find(a => a.name === name);
        const run = (operation: string) => save('plugin', { name, operation });
        const path = app?.kind === 'main' ? 'app/' : 'apps/' + encodeURIComponent(name) + '/';
        const base = new URL(document.baseURI);
        if (!base.pathname.endsWith('/')) base.pathname += '/';
        return (
          <div className='row item appRow' key={name}>
            <div>
              <b>{name}</b> <span className={'tag ' + (app?.status ?? '')}>{app ? labels[app.status] : '未加载'}</span>
              <p>{plugin ? '启动时' + (plugin.enabled ? '启用' : '停用') + ' · 顺序 ' + plugin.order : app?.kind === 'main' ? '主应用' : '插件应用'}</p>
              {app?.error && <p className='warn'>{app.error.message}</p>}
            </div>
            <div className='actions'>
              {app?.status === 'ready' && app.capabilities.web && (
                <a className='button primary' href={new URL(path, base).href} target='_blank' rel='noopener noreferrer'>
                  打开面板 ↗
                </a>
              )}
              {plugin && (
                <>
                  <button onClick={() => select(plugin)}>配置</button>
                  {(!plugin.enabled || app?.status !== 'ready') && (
                    <button disabled={busy} onClick={() => run('enable')}>
                      启用
                    </button>
                  )}
                  {(plugin.enabled || app?.status === 'ready') && (
                    <details>
                      <summary>更多</summary>
                      <div className='actions'>
                        {plugin.enabled && (
                          <button disabled={busy} onClick={() => run('reload')}>
                            重载
                          </button>
                        )}
                        <button disabled={busy} className='danger' onClick={() => confirm('停用 ' + name + ' 并修改启动配置？') && run('disable')}>
                          停用
                        </button>
                      </div>
                    </details>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}
      {selected && <Options plugin={selected} close={() => select(undefined)} />}
    </section>
  );
}

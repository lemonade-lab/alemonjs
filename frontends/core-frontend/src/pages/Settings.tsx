import './editor.scss';
import './administration.scss';
import { sections, useNavigation } from './navigation';
import { PanelsTopLeft, Package } from 'lucide-preact';
import { Item, ItemContent, ItemActions } from '@/components/ui/item';
import { Field, FieldGroup } from '@/components/ui/field';
import { useDraft } from './drafts';
import { DropdownMenu } from '@/components/ui/dropdown-menu';
import { Empty } from '@/components/ui/empty';
import { FilterBar, SearchInput } from '@/components/ui/input-group';

import { useConfirm } from '@/components/ui/alert-dialog';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Button, buttonVariants } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { lazy } from 'preact/compat';
import { useRef, useState, useLayoutEffect } from 'preact/hooks';
import type { Plugin, Value } from '@/api/console';
import type { RuntimeApp } from '@/api/runtime';
import { useConsole, EditorActions, Task, Sections } from './shared';

const ConfigTransfer = lazy(() => import('./ConfigTransfer'));
function updateDraft(values: Record<string, Value>, key: string, value: Value, reset: boolean) {
  if (!reset) return { ...values, [key]: value };
  return Object.fromEntries(Object.entries(values).filter(([name]) => name !== key));
}

export function Settings({ scope, select }: { scope: string; select: (name: string) => void }) {
  const { state, busy, save } = useConsole();
  const [changes, set] = useState<Record<string, Value>>({});
  const { page, open } = useNavigation();
  const tab = sections.indexOf(page);
  const count = Object.keys(changes).length;
  useDraft(count > 0);
  const [query, search] = useState('');
  const ask = useConfirm();
  const term = query.trim().toLowerCase();
  const modifiedButton = useRef<HTMLButtonElement>(null);
  const [modified, onlyModified] = useState(false);
  const fields = state.fields
    .filter(f => !modified || f.path in changes)
    .filter(f =>
      term
        ? [f.path, f.title, f.hint].join(' ').toLowerCase().includes(term)
        : modified || (f.path.startsWith('processor.') ? 1 : f.path.startsWith('disabled_selects.') ? 2 : 0) === tab
    );
  const display = (v: Value) => (v == null ? '默认' : typeof v === 'boolean' ? (v ? '开启' : '关闭') : String(v));
  const changed = state.fields.filter(f => f.path in changes);
  async function confirmSave() {
    const summary = changed
      .map(f => f.title + '　' + display(state.values[f.path]) + ' → ' + display(changes[f.path]) + (f.restart ? '（重启生效）' : ''))
      .join('\n');
    if (await ask({ title: '确认保存 ' + count + ' 项配置', description: summary, action: '保存配置' })) {
      if (await save('config', changes)) set({});
    }
  }
  useLayoutEffect(() => {
    onlyModified(false);
    search('');
  }, [page]);
  if (page === 21)
    return (
      <Card>
        <ConfigTransfer dirty={count > 0} name={state.apps.some(app => app.name === scope) ? scope : ''} select={select} />
      </Card>
    );
  return (
    <Card>
      <div className='row'>
        <h2>
          {['基础服务', '处理参数', '事件接收'][tab]} <small role='status'>{fields.length} 项</small>
        </h2>{' '}
        {tab === 0 && (
          <Task title='其他设置'>
            <section className='related-pages data-list'>
              {[
                ['消息处理', 25],
                ['事件开关', 26],
                ['配置文件管理', 21]
              ].map(([label, id]) => (
                <Button variant='ghost' key={id} onClick={() => open(+id)}>
                  {label}
                  <span>›</span>
                </Button>
              ))}
            </section>
          </Task>
        )}
      </div>
      <div className='row mt-4'>
        <SearchInput placeholder='搜索全部配置' value={query} onValueChange={search} />
        <Button ref={modifiedButton} size='sm' aria-pressed={modified} variant='outline' className='modified-filter' onClick={() => onlyModified(!modified)}>
          仅看本次修改 · {count}
        </Button>
      </div>
      {!fields.length && (
        <Empty>
          {modified && !count ? '暂无未保存的修改' : '未找到匹配项'}
          {modified && (
            <Button
              variant='link'
              onClick={() => {
                onlyModified(false);
                search('');
                modifiedButton.current?.focus();
              }}
            >
              查看全部配置
            </Button>
          )}
        </Empty>
      )}
      <div className='data-list'>
        {fields.map(f => {
          const value = f.path in changes ? changes[f.path] : state.values[f.path];
          const update = (v: Value) => set(prev => updateDraft(prev, f.path, v, v === state.values[f.path]));
          return (
            <div key={f.path} className='row item'>
              <div>
                <label className='font-semibold cursor-pointer' htmlFor={'setting-' + f.path}>
                  {f.title}
                </label>{' '}
                <Button
                  disabled={!(f.path in changes)}
                  size='sm'
                  variant='ghost'
                  aria-label={f.path in changes ? '恢复' + f.title : undefined}
                  data-restore={f.path in changes || undefined}
                  onClick={e => {
                    const buttons = Array.from(e.currentTarget.closest('main')?.querySelectorAll<HTMLButtonElement>('[data-restore]') ?? []);
                    const index = buttons.indexOf(e.currentTarget);
                    (buttons[index + 1] ?? buttons[index - 1] ?? modifiedButton.current)?.focus();
                    update(state.values[f.path]);
                  }}
                >
                  {f.path in changes ? '恢复原值' : f.restart ? '重启生效' : '即时生效'}
                </Button>
                <p id={'hint-' + f.path}>{f.hint}</p>
              </div>
              {typeof f.initial === 'number' ? (
                <Input
                  id={'setting-' + f.path}
                  aria-label={f.title}
                  aria-describedby={'hint-' + f.path}
                  type='number'
                  value={String(value ?? '')}
                  placeholder={String(f.initial || '默认')}
                  onInput={e => update(e.currentTarget.value === '' ? null : Number(e.currentTarget.value))}
                />
              ) : typeof f.initial === 'boolean' && !f.options ? (
                <div className='setting-switch'>
                  <Button variant='ghost' size='sm' disabled={value == null} aria-label={'使用默认值 ' + f.title} onClick={() => update(null)}>
                    {value == null ? '已用默认值' : '使用默认值'}
                  </Button>
                  <input
                    type='checkbox'
                    role='switch'
                    aria-label={f.title}
                    aria-describedby={'hint-' + f.path}
                    id={'setting-' + f.path}
                    checked={Boolean(value ?? f.initial)}
                    onChange={e => update(e.currentTarget.checked)}
                  />
                </div>
              ) : (
                <NativeSelect
                  id={'setting-' + f.path}
                  aria-label={f.title}
                  aria-describedby={'hint-' + f.path}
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
                </NativeSelect>
              )}
            </div>
          );
        })}
      </div>
      <p className='setting-note'>只写入修改项，启动参数优先于文件配置。空白表示沿用默认值。</p>
      <div className='actions footer saveBar'>
        <Button
          variant='ghost'
          disabled={!count || busy}
          onClick={async () => {
            if (await ask({ title: '撤销更改', description: '恢复 ' + count + ' 项配置的原值？', action: '撤销更改' })) set({});
          }}
        >
          撤销更改
        </Button>
        <Button variant='default' disabled={!count || busy} onClick={confirmSave}>
          保存配置 · {count}
        </Button>
      </div>
    </Card>
  );
}
function Options({ plugin }: { plugin: Plugin }) {
  const { saved } = useNavigation();
  const { busy, save } = useConsole();
  const [business, change] = useState<Record<string, Value>>({});
  const [prefix, setPrefix] = useState(plugin.prefix);
  const [order, setOrder] = useState(String(plugin.order));
  const [mention, setMention] = useState(String(plugin.channelMentionOnly ?? ''));
  const guard = useDraft(
    !!Object.keys(business).length || order !== String(plugin.order) || prefix !== plugin.prefix || mention !== String(plugin.channelMentionOnly ?? '')
  );
  return (
    <div className='plugin-editor'>
      <div className='row'>
        <h2>{plugin.name}</h2>
        <Badge>{plugin.enabled ? '启动时启用' : '启动时停用'}</Badge>
      </div>
      <div className='stack'>
        <Sections names={['启动设置', '业务字段']}>
          <FieldGroup>
            <Field label='加载顺序' description='数值越小，越早加载' required error={!order ? '请输入加载顺序' : undefined}>
              {control => <Input {...control} type='number' value={order} onInput={e => setOrder(e.currentTarget.value)} />}
            </Field>
            <Field label='路由指令前缀'>
              {control => <Input {...control} placeholder='沿用插件规则' value={prefix} onInput={e => setPrefix(e.currentTarget.value)} />}
            </Field>
            <Field label='群聊提及策略'>
              {control => (
                <NativeSelect {...control} value={mention} onChange={e => setMention(e.currentTarget.value)}>
                  <option value=''>继承</option>
                  <option value='true'>需要 @</option>
                  <option value='false'>无需 @</option>
                </NativeSelect>
              )}
            </Field>
          </FieldGroup>
          <div className='data-list'>
            {!plugin.fields.length && <p>该插件未提供业务字段</p>}
            {plugin.fields.length > 0 && (
              <>
                <h2>插件业务配置</h2>
                <p>仅保存改动的字段。密钥留空保持原值。若插件未监听配置，请保存后重载。</p>
              </>
            )}
            {plugin.fields.map(f => {
              const v = business[f.key] ?? f.value;
              const update = (value: Value) => {
                const reset = value === null || (f.secret ? value === '' : f.value === value);
                change(prev => updateDraft(prev, f.key, value, reset));
              };
              return (
                <Field key={f.key} label={f.title} required={f.required && !f.secret} description={f.secret ? '留空保持原密钥' : undefined}>
                  {control =>
                    f.type === 'boolean' ? (
                      <NativeSelect
                        {...control}
                        value={String(v ?? '')}
                        onChange={e => update(e.currentTarget.value === '' ? null : e.currentTarget.value === 'true')}
                      >
                        <option value=''>沿用原值</option>
                        <option value='true'>开启</option>
                        <option value='false'>关闭</option>
                      </NativeSelect>
                    ) : (
                      <Input
                        {...control}
                        autoComplete='off'
                        type={f.secret ? 'password' : f.type === 'number' ? 'number' : 'text'}
                        placeholder={f.key}
                        value={String(v ?? '')}
                        onInput={e =>
                          update(f.type === 'number' ? (e.currentTarget.value === '' ? null : Number(e.currentTarget.value)) : e.currentTarget.value)
                        }
                      />
                    )
                  }
                </Field>
              );
            })}
          </div>
        </Sections>
        <EditorActions>
          <Button disabled={busy} onClick={guard(() => saved(1))}>
            取消
          </Button>
          <Button
            variant='default'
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
                saved(1);
            }}
          >
            保存插件配置
          </Button>
        </EditorActions>
      </div>
    </div>
  );
}
const labels = { discovered: '已发现', loading: '加载中', ready: '运行中', failed: '加载失败', disposed: '已停止' };
export function Apps({
  runtime,
  filter,
  setFilter,
  openPanel,
  logs
}: {
  openPanel: (name: string) => (() => void) | undefined;
  logs: (name: string) => void;
  runtime: RuntimeApp[];
  filter: string;
  setFilter: (value: string) => void;
}) {
  const ask = useConfirm();
  const [query, search] = useState('');
  const running = new Map(runtime.map(a => [a.name, a]));
  const { state, busy, save } = useConsole();
  const { page, detail, open } = useNavigation();
  if (page === 19) {
    const plugin = state.apps.find(a => a.name === detail);
    return (
      <Card>
        <div className='entity-picker'>
          <label htmlFor='plugin-selection'>选择插件</label>
          <NativeSelect
            id='plugin-selection'
            value={plugin?.name ?? ''}
            onChange={e => {
              const name = e.currentTarget.value;
              e.currentTarget.value = plugin?.name ?? '';
              open(19, name);
            }}
          >
            <option value=''>请选择插件</option>
            {state.apps.map(a => (
              <option key={a.name} value={a.name}>
                {a.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        {plugin ? (
          <Options key={plugin.name} plugin={plugin} />
        ) : (
          <section className='related-pages data-list'>
            {detail && <p>插件已移除，请重新选择</p>}
            {!state.apps.length && <Empty>暂无已配置的插件</Empty>}
            {state.apps.map(app => (
              <Button variant='ghost' key={app.name} onClick={() => open(19, app.name)}>
                <strong>{app.name}</strong>
                <small>
                  {app.enabled ? '启动时启用' : '已停用'}
                  {'\u3000'}›
                </small>
              </Button>
            ))}
          </section>
        )}
      </Card>
    );
  }
  const names = [...new Set([...runtime.filter(a => a.kind === 'main').map(a => a.name), ...state.apps.map(a => a.name), ...runtime.map(a => a.name)])];
  const matches = names.filter(name => (!filter || (running.get(name)?.status ?? 'off') === filter) && name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Card>
      <div className='row'>
        <h2>
          {page === 18 ? '加载失败' : '应用与插件'} · {matches.length}
          {matches.length !== names.length && ' / ' + names.length}
        </h2>
        {page === 18 ? (
          <SearchInput placeholder='搜索异常应用' value={query} onValueChange={search} />
        ) : (
          <FilterBar
            active={!!filter}
            reset={() => {
              search('');
              setFilter('');
            }}
          >
            <SearchInput aria-label='搜索应用或插件' placeholder='搜索应用或插件' value={query} onValueChange={search} />
            <NativeSelect
              aria-label='运行状态'
              value={filter}
              onChange={e => (e.currentTarget.value === 'failed' ? open(18) : setFilter(e.currentTarget.value))}
            >
              <option value=''>全部状态 · {names.length}</option>
              {Object.entries({ ...labels, off: '未加载' }).map(([value, label]) => (
                <option key={value} value={value}>
                  {label} · {names.filter(n => (running.get(n)?.status ?? 'off') === value).length}
                </option>
              ))}
            </NativeSelect>
          </FilterBar>
        )}
      </div>
      <p>{page === 18 ? '修复后可在更多操作中重载插件。' : '仅配置中的插件支持启停和重载。停用也会修改下次启动配置。'}</p>
      {!matches.length && <Empty>{page === 18 && !query ? '未发现加载失败的应用' : names.length ? '没有符合筛选条件的应用' : '暂无应用'}</Empty>}
      <div className='data-list'>
        {matches.map(name => {
          const app = running.get(name);
          const plugin = app?.kind === 'main' ? undefined : state.apps.find(a => a.name === name);
          const enter = openPanel(name);
          const run = (operation: string) => save('plugin', { name, operation });
          const path = app?.kind === 'main' ? 'app/' : 'apps/' + encodeURIComponent(name) + '/';
          const base = new URL(document.baseURI);
          if (!base.pathname.endsWith('/')) base.pathname += '/';
          return (
            <Item key={name}>
              <span aria-hidden='true' className='app-symbol'>
                {app?.kind === 'main' ? <PanelsTopLeft /> : <Package />}
              </span>
              <ItemContent>
                <b>{name}</b>{' '}
                <Badge
                  variant={app?.status === 'ready' ? 'success' : app?.status === 'failed' ? 'destructive' : 'secondary'}
                  className='ml-1 gap-1.5 whitespace-nowrap'
                >
                  <span aria-hidden='true' className={'size-1.5 rounded-full bg-current ' + (app?.status === 'loading' ? 'motion-safe:animate-pulse' : '')} />
                  {app ? labels[app.status] : '未加载'}
                </Badge>
                <p>{plugin ? '启动时' + (plugin.enabled ? '启用' : '停用') + ' · 顺序 ' + plugin.order : app?.kind === 'main' ? '主应用' : '插件应用'}</p>
                {app?.error && <pre className='failure-info'>{app.error.message}</pre>}
              </ItemContent>
              <ItemActions>
                {enter && (
                  <Button variant='default' onClick={enter}>
                    进入面板
                  </Button>
                )}
                {app?.error && (
                  <Button variant='ghost' onClick={() => logs(name)}>
                    查看日志
                  </Button>
                )}
                {app?.status === 'ready' && app.capabilities.web && (
                  <a
                    className={buttonVariants({ variant: enter ? 'outline' : 'default', className: 'no-underline' })}
                    href={new URL(path, base).href}
                    target='_blank'
                    rel='noopener noreferrer'
                  >
                    打开面板 ↗
                  </a>
                )}
                {plugin && (
                  <>
                    <Button variant='ghost' onClick={() => open(19, plugin.name)}>
                      配置
                    </Button>
                    {(!plugin.enabled || app?.status !== 'ready') && (
                      <Button disabled={busy} onClick={() => run('enable')}>
                        启用
                      </Button>
                    )}
                    {(plugin.enabled || app?.status === 'ready') && (
                      <DropdownMenu
                        label={name + ' 更多操作'}
                        disabled={busy}
                        items={[
                          ...(plugin.enabled ? [{ label: '重载', onSelect: () => run('reload') }] : []),
                          {
                            label: '停用',
                            danger: true,
                            onSelect: async () => {
                              if (await ask({ title: '停用应用', description: '停用 ' + name + ' 并修改启动配置？', action: '停用', destructive: true }))
                                await run('disable');
                            }
                          }
                        ]}
                      />
                    )}
                  </>
                )}
              </ItemActions>
            </Item>
          );
        })}
      </div>
    </Card>
  );
}

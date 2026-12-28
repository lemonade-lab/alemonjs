import { Item, ItemContent, ItemActions } from '@/components/ui/item';
import { Field, FieldGroup } from '@/components/ui/field';
import { useDraft } from './drafts';
import { DropdownMenu } from '@/components/ui/dropdown-menu';
import { Empty } from '@/components/ui/empty';
import { FilterBar, SearchInput } from '@/components/ui/input-group';
import { Tabs } from '@/components/ui/tabs';
import { useConfirm } from '@/components/ui/alert-dialog';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { Button, buttonVariants } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card } from '@/components/ui/card';
import { ConfigTransfer } from './ConfigTransfer';
import { useRef, useState } from 'preact/hooks';
import type { Plugin, Value } from '@/api/console';
import type { RuntimeApp } from '@/api/runtime';
import { Dialog, useConsole } from './shared';

export function Settings({ scope, select }: { scope: string; select: (name: string) => void }) {
  const { state, busy, save } = useConsole();
  const [changes, set] = useState<Record<string, Value>>({});
  const [tab, switchTab] = useState(0);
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
  return (
    <Card>
      <Tabs
        label='配置分区'
        items={['基础服务', '消息处理', '事件开关', '配置文件管理']}
        value={tab}
        onValueChange={i => {
          switchTab(i);
          onlyModified(false);
          search('');
        }}
      >
        <div hidden={tab !== 3}>
          <ConfigTransfer dirty={count > 0} name={state.apps.some(app => app.name === scope) ? scope : ''} select={select} />
        </div>
        {tab !== 3 && (
          <>
            <p>只写入修改项，启动参数优先于文件配置。空白表示沿用默认值。</p>
            <div className='row mt-4'>
              <SearchInput placeholder='搜索全部配置' value={query} onValueChange={search} />
              <Button ref={modifiedButton} size='sm' aria-pressed={modified} variant={modified ? 'default' : 'outline'} onClick={() => onlyModified(!modified)}>
                仅看本次修改 · {count}
              </Button>
              {(term || modified) && <small role='status'>匹配 {fields.length} 项</small>}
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
            {fields.map(f => {
              const value = f.path in changes ? changes[f.path] : state.values[f.path];
              const update = (v: Value) =>
                set(prev => {
                  const next = { ...prev };
                  if (v === state.values[f.path]) delete next[f.path];
                  else next[f.path] = v;
                  return next;
                });
              return (
                <div key={f.path} className='row item'>
                  <div>
                    <label className='font-semibold cursor-pointer' htmlFor={'setting-' + f.path}>
                      {f.title}
                    </label>{' '}
                    {f.path in changes && <Badge variant='secondary'>已修改</Badge>} <small>{f.restart ? '重启生效' : '即时生效'}</small>
                    <p id={'hint-' + f.path}>{f.hint}</p>
                    {f.path in changes && (
                      <Button
                        size='sm'
                        variant='ghost'
                        aria-label={'恢复' + f.title}
                        data-restore
                        onClick={e => {
                          const buttons = Array.from(e.currentTarget.closest('[role=tabpanel]')!.querySelectorAll<HTMLButtonElement>('[data-restore]'));
                          const index = buttons.indexOf(e.currentTarget);
                          (buttons[index + 1] ?? buttons[index - 1] ?? modifiedButton.current)?.focus();
                          update(state.values[f.path]);
                        }}
                      >
                        恢复原值
                      </Button>
                    )}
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
          </>
        )}
      </Tabs>
      {(tab !== 3 || count > 0) && (
        <div className='actions footer saveBar'>
          <Button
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
      )}
    </Card>
  );
}
function Options({ plugin, close }: { plugin: Plugin; close: () => void }) {
  const { busy, save } = useConsole();
  const [business, change] = useState<Record<string, Value>>({});
  const [prefix, setPrefix] = useState(plugin.prefix);
  const [order, setOrder] = useState(String(plugin.order));
  const [mention, setMention] = useState(String(plugin.channelMentionOnly ?? ''));
  const guard = useDraft(
    !!Object.keys(business).length || order !== String(plugin.order) || prefix !== plugin.prefix || mention !== String(plugin.channelMentionOnly ?? '')
  );
  return (
    <Dialog title={plugin.name} close={guard(close)}>
      <div className='stack'>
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
                    onInput={e => update(f.type === 'number' ? (e.currentTarget.value === '' ? null : Number(e.currentTarget.value)) : e.currentTarget.value)}
                  />
                )
              }
            </Field>
          );
        })}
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
              close();
          }}
        >
          保存插件配置
        </Button>
      </div>
    </Dialog>
  );
}
const labels = { discovered: '已发现', loading: '加载中', ready: '运行中', failed: '加载失败', disposed: '已停止' };
export function Apps({ runtime, filter, setFilter }: { runtime: RuntimeApp[]; filter: string; setFilter: (value: string) => void }) {
  const ask = useConfirm();
  const [query, search] = useState('');
  const running = new Map(runtime.map(a => [a.name, a]));
  const { state, busy, save } = useConsole();
  const [selected, select] = useState<Plugin>();
  const names = [...new Set([...runtime.filter(a => a.kind === 'main').map(a => a.name), ...state.apps.map(a => a.name), ...runtime.map(a => a.name)])];
  const matches = names.filter(name => (!filter || (running.get(name)?.status ?? 'off') === filter) && name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Card>
      <div className='row'>
        <h2>
          应用与插件 · {matches.length}
          {matches.length !== names.length && ' / ' + names.length}
        </h2>
        <FilterBar
          active={!!filter}
          reset={() => {
            search('');
            setFilter('');
          }}
        >
          <SearchInput aria-label='搜索应用或插件' placeholder='搜索应用或插件' value={query} onValueChange={search} />
          <NativeSelect aria-label='运行状态' value={filter} onChange={e => setFilter(e.currentTarget.value)}>
            <option value=''>全部状态</option>
            {Object.entries({ ...labels, off: '未加载' }).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </NativeSelect>
        </FilterBar>
      </div>
      <p>仅配置中的插件支持启停和重载。停用会同时修改下次启动配置。</p>
      {!matches.length && <Empty>{names.length ? '没有符合筛选条件的应用' : '暂无应用'}</Empty>}
      {matches.map(name => {
        const app = running.get(name);
        const plugin = app?.kind === 'main' ? undefined : state.apps.find(a => a.name === name);
        const run = (operation: string) => save('plugin', { name, operation });
        const path = app?.kind === 'main' ? 'app/' : 'apps/' + encodeURIComponent(name) + '/';
        const base = new URL(document.baseURI);
        if (!base.pathname.endsWith('/')) base.pathname += '/';
        return (
          <Item key={name}>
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
              {app?.error && <p className='warn'>{app.error.message}</p>}
            </ItemContent>
            <ItemActions>
              {app?.status === 'ready' && app.capabilities.web && (
                <a
                  className={buttonVariants({ variant: 'default', className: 'no-underline' })}
                  href={new URL(path, base).href}
                  target='_blank'
                  rel='noopener noreferrer'
                >
                  打开面板 ↗
                </a>
              )}
              {plugin && (
                <>
                  <Button onClick={() => select(plugin)}>配置</Button>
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
      {selected && <Options plugin={selected} close={() => select(undefined)} />}
    </Card>
  );
}

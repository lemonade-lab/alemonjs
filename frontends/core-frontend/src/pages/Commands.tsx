import { problem, summary } from './FormatFields';
import { Switch } from '@/components/ui/switch';
import { Item, ItemContent, ItemActions } from '@/components/ui/item';
import { Field, FieldGroup } from '@/components/ui/field';
import { Alert } from '@/components/ui/alert';
import { NativeSelect } from '@/components/ui/native-select';
import { useChanged } from './drafts';
import { Collapsible } from '@/components/ui/collapsible';
import { Empty } from '@/components/ui/empty';
import { SearchInput } from '@/components/ui/input-group';
import { Checkbox } from '@/components/ui/checkbox';
import { useConfirm } from '@/components/ui/alert-dialog';
import { Card } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { CommandScope, PermissionButton } from './Permissions';
import type { Samples } from './CanvasPreview';
import { CommandTransfer } from './CommandTransfer';
import { BlockList } from './BlockList';

import { useState } from 'preact/hooks';
import type { Rule, ReplyBlock } from '@/api/console';
import { Dialog, Gallery, Upload, useConsole } from './shared';

function Editor({ index, close }: { index: number; close: () => void }) {
  const { state, save, busy } = useConsole();

  const current = state.rules[index];
  const [rule, set] = useState<Rule>(
    current ?? {
      blocks: [],
      trigger: '',
      aliases: [],
      text: '',
      image: '',
      automatic: false,
      help: false,
      enabled: true
    }
  );
  const [aliases, setAliases] = useState(rule.aliases.join('，'));
  const patch = (value: Partial<Rule>) => set({ ...rule, ...value });
  const names = [rule.trigger, ...aliases.split(/[,，\n]/)].map(s => s.trim()).filter(Boolean);
  const conflicts = state.commands.filter(c => names.includes(c.trigger));
  const submit = async () => {
    const rules = [...state.rules];
    rules[index < 0 ? rules.length : index] = {
      ...rule,
      aliases: aliases
        .split(/[,，\n]/)
        .map(s => s.trim())
        .filter(Boolean)
    };
    if (await save('rules', rules)) close();
  };

  const [overrides, sample] = useState<Samples>({});
  const directory = new Map<string, string>();
  for (const r of state.rules) if (r !== current && r.enabled && !r.help) directory.set(r.trigger, r.trigger);
  for (const c of state.commands)
    if (c.kind !== '正则' && !directory.has(c.trigger)) directory.set(c.trigger, c.trigger + (c.description ? '  ' + c.description : ''));
  const defaults: Samples = {
    ...Object.fromEntries(state.variables.map(v => [v.key, v.example])),
    'message.text': rule.trigger,
    'help.commands': Array.from(directory.values()).join('\n').slice(0, 16000) || '暂无可用指令'
  };
  const values = { ...defaults, ...overrides };
  const updateSamples = (v: Samples) => sample(Object.fromEntries(Object.entries(v).filter(([key, value]) => defaults[key] !== value)));
  const legacy: ReplyBlock[] = [];
  if (rule.text || rule.automatic) legacy.push({ type: 'text', text: [rule.text, rule.automatic ? '{{help.commands}}' : ''].filter(Boolean).join('\n') });
  if (rule.image) legacy.push({ type: 'image', image: rule.image });
  const blocks = rule.blocks ?? legacy;
  const setBlocks = (blocks: ReplyBlock[]) => patch({ blocks, text: '', image: '', automatic: false });
  const local = /^[a-f0-9]{64}\./.test(rule.image);
  const guard = useChanged([rule, aliases]);

  const editor = (
    <>
      <div className='message-settings'>
        <FieldGroup className='stack'>
          <Field label='触发词' required error={!rule.trigger.trim() ? '请输入触发词' : undefined}>
            {control => (
              <Input {...control} value={rule.trigger} placeholder='/早安' maxLength={100} onInput={e => patch({ trigger: e.currentTarget.value })} />
            )}
          </Field>
          <CommandScope policy={rule.permission} change={permission => patch({ permission })} />
          <Collapsible open={!!current?.aliases.length} label={<>别名</>}>
            <Field label='其他触发词' description='多个别名用逗号分隔'>
              {control => <Input {...control} value={aliases} placeholder='/早上好，/早' onInput={e => setAliases(e.currentTarget.value)} />}
            </Field>
          </Collapsible>
          {conflicts.length > 0 && (
            <Alert variant='warning' role='status'>
              与 {conflicts.map(c => c.app).join('、')} 同名。启用后优先于插件响应路由。
            </Alert>
          )}

          {!rule.blocks && current && rule.text.includes('{{') ? (
            <>
              <Button onClick={() => setBlocks(legacy)}>使用可视化消息块编辑</Button>
              <small>原有回复按原格式发送。转换后支持变量和多段图文。</small>
              <Field label='回复文字'>
                {control => (
                  <Textarea
                    {...control}
                    rows={4}
                    maxLength={4000}
                    value={rule.text}
                    placeholder='输入要发送的消息'
                    onInput={e => patch({ text: e.currentTarget.value })}
                  />
                )}
              </Field>
              {rule.help && (
                <label>
                  <Checkbox checked={rule.automatic} onInput={e => patch({ automatic: e.currentTarget.checked })} /> 自动附加可用指令目录
                </label>
              )}
              <Field label='在线图片地址'>
                {control => (
                  <Input
                    {...control}
                    value={local ? '' : rule.image}
                    placeholder='https://… 或从下方选择素材'
                    onInput={e => patch({ image: e.currentTarget.value.trim() })}
                  />
                )}
              </Field>
              <div className='actions'>
                <Upload choose={image => patch({ image })} />
                {rule.image && <Button onClick={() => patch({ image: '' })}>移除图片</Button>}
              </div>
              <Gallery selected={rule.image} choose={image => patch({ image })} />
            </>
          ) : (
            <BlockList values={values} blocks={blocks} setBlocks={setBlocks} catalog sample={updateSamples} />
          )}
        </FieldGroup>
      </div>
      <div className='row footer saveBar command-save'>
        <label>
          <Switch checked={rule.enabled} onCheckedChange={enabled => patch({ enabled })} /> 启用指令
        </label>
        <Button variant='default' disabled={busy || !rule.trigger.trim() || !blocks.length || (!!rule.blocks && blocks.some(problem))} onClick={submit}>
          保存指令
        </Button>
      </div>
    </>
  );
  return (
    <Dialog title={index < 0 ? '新增指令' : '编辑指令'} close={guard(close)}>
      {editor}
    </Dialog>
  );
}

export default function Commands({ initialFilter = 'all' }: { initialFilter?: string }) {
  const ask = useConfirm();
  const { state, save, busy } = useConsole();
  const [editing, edit] = useState<number | null>(null);
  const [query, search] = useState('');
  const [filter, filterBy] = useState(initialFilter);
  const matches = (s: string) => s.toLowerCase().includes(query.trim().toLowerCase());
  const rules = state.rules
    .map((rule, i) => ({ rule, i }))
    .filter(({ rule }) => filter === 'all' || rule.enabled === (filter === 'enabled'))
    .filter(({ rule: r }) => matches([r.trigger, ...r.aliases, r.text, ...(r.blocks?.map(summary) ?? [])].join(' ')));
  async function batch(enabled: boolean) {
    const visible = new Set(rules.filter(({ rule }) => rule.enabled !== enabled).map(({ i }) => i));
    if (!visible.size) return;
    const action = enabled ? '启用' : '停用';
    if (
      await ask({
        title: '批量' + action,
        description: '确定' + action + '当前筛选中的 ' + visible.size + ' 条自定义指令？',
        action,
        destructive: !enabled
      })
    )
      await save(
        'rules',
        state.rules.map((rule, i) => (visible.has(i) ? { ...rule, enabled } : rule))
      );
  }
  return (
    <>
      <div className='row toolbar'>
        <SearchInput placeholder='搜索触发词、别名或回复内容' value={query} onValueChange={search} />
        <div className='actions'>
          <CommandTransfer
            visible={rules.map(({ rule }) => rule)}
            imported={() => {
              search('');
              filterBy('all');
            }}
          />
          <Button variant='default' onClick={() => edit(-1)}>
            ＋ 新增指令
          </Button>
        </div>
      </div>
      <Card>
        <div className='row'>
          <h2>自定义指令 · {rules.length}</h2>
          <div className='actions'>
            <NativeSelect aria-label='自定义指令状态' value={filter} onChange={e => filterBy(e.currentTarget.value)}>
              <option value='all'>全部状态</option>
              <option value='enabled'>已启用</option>
              <option value='disabled'>已停用</option>
            </NativeSelect>
            {rules.length > 1 && (
              <>
                <Button size='sm' disabled={busy || rules.every(({ rule }) => rule.enabled)} onClick={() => batch(true)}>
                  批量启用 · {rules.filter(({ rule }) => !rule.enabled).length}
                </Button>
                <Button size='sm' disabled={busy || rules.every(({ rule }) => !rule.enabled)} onClick={() => batch(false)}>
                  批量停用 · {rules.filter(({ rule }) => rule.enabled).length}
                </Button>
              </>
            )}
          </div>
        </div>
        <p>指令和别名在选定的会话范围内精确匹配。群聊包含频道。</p>
        {!rules.length && <Empty>{query || filter !== 'all' ? '没有匹配的指令' : '新增指令后，可在气泡中添加「指令目录」制作 /帮助。'}</Empty>}
        {rules.map(({ rule: r, i }) => (
          <Item key={i}>
            <ItemContent>
              <b>{r.trigger}</b> <small>{r.enabled ? '启用' : '停用'}</small>
              {!!r.aliases.length && <p>{r.aliases.join(' · ')}</p>}
            </ItemContent>
            <ItemActions>
              <PermissionButton index={i} title={r.trigger} policy={r.permission} />
              <Button onClick={() => edit(i)}>编辑</Button>
              <Button
                disabled={busy}
                onClick={() =>
                  save(
                    'rules',
                    state.rules.map((a, j) => (i === j ? { ...a, enabled: !a.enabled } : a))
                  )
                }
              >
                {r.enabled ? '停用' : '启用'}
              </Button>
              <Button
                disabled={busy}
                variant='destructive'
                onClick={async () =>
                  (await ask({ title: '删除指令', description: '确定删除「' + r.trigger + '」及其别名和回复内容？', action: '删除', destructive: true })) &&
                  save(
                    'rules',
                    state.rules.filter((_, j) => i !== j)
                  )
                }
              >
                删除
              </Button>
            </ItemActions>
          </Item>
        ))}
      </Card>
      {editing !== null && <Editor index={editing} close={() => edit(null)} />}
    </>
  );
}

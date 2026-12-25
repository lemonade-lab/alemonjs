import { PermissionButton } from './Permissions';
import type { Samples } from './CanvasPreview';
import { BlockList, MessagePreview } from './BlockList';
import { Designer, template } from './Designer';
import './studio.scss';
import { useState } from 'preact/hooks';
import type { Rule, ReplyBlock, ReplyCanvas } from '@/api/console';
import { Dialog, Gallery, Upload, useConsole } from './shared';

function Editor({ index, help, close }: { index: number; help: boolean; close: () => void }) {
  const { state, save, busy } = useConsole();
  const current = state.rules[index];
  const [rule, set] = useState<Rule>(
    current ?? {
      blocks: help ? undefined : [{ type: 'text', text: '' }],
      trigger: help ? '/帮助' : '',
      aliases: [],
      text: help ? '可用指令' : '',
      image: '',
      automatic: help,
      help,
      enabled: !help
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
  const [design, open] = useState<{ index: number; canvas: ReplyCanvas; replace?: boolean }>();
  const [overrides, sample] = useState<Samples>({});
  const directory = new Map<string, string>();
  for (const r of state.rules) if (r.enabled && !r.help) directory.set(r.trigger, r.trigger);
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
  const replace = (index: number, block: ReplyBlock) => {
    const next = blocks.slice();
    next[index] = block;
    setBlocks(next);
  };
  const imageHelp = () => {
    const canvas = template(true);
    const heading = canvas.layers[5];
    if (current && !rule.blocks && rule.text && rule.text !== '可用指令' && heading.type === 'text') heading.text = rule.text;
    open({ index: 0, canvas, replace: true });
  };
  const local = /^[a-f0-9]{64}\./.test(rule.image);
  return (
    <>
      <div className='editor'>
        <div className='stack'>
          <label>
            触发词
            <input value={rule.trigger} placeholder='/早安' maxLength={100} onInput={e => patch({ trigger: e.currentTarget.value })} />
          </label>
          <details open={!!current?.aliases.length}>
            <summary>别名</summary>
            <label>
              其他触发词
              <input value={aliases} placeholder='多个别名用逗号分隔' onInput={e => setAliases(e.currentTarget.value)} />
            </label>
          </details>
          {conflicts.length > 0 && <p className='warn'>与 {conflicts.map(c => c.app).join('、')} 同名。启用后优先于插件响应路由。</p>}
          <div className='row'>
            <b>消息内容</b>
            <small>{blocks.length} / 16</small>
          </div>
          {help && !rule.blocks && (
            <button className='designCall' aria-label='设计帮助图片' onClick={imageHelp}>
              设计帮助图片　↗
            </button>
          )}
          {!rule.blocks && current && !current.blocks ? (
            <>
              <button onClick={() => setBlocks(legacy)}>使用可视化消息块编辑</button>
              <small>原有回复按原格式发送。转换后支持变量和多段图文。</small>
              <label>
                回复文字
                <textarea rows={4} maxLength={4000} value={rule.text} placeholder='输入要发送的消息' onInput={e => patch({ text: e.currentTarget.value })} />
              </label>
              {help && (
                <label>
                  <input type='checkbox' checked={rule.automatic} onInput={e => patch({ automatic: e.currentTarget.checked })} /> 自动附加可用指令目录
                </label>
              )}
              <label>
                在线图片地址
                <input value={local ? '' : rule.image} placeholder='https://… 或从下方选择素材' onInput={e => patch({ image: e.currentTarget.value.trim() })} />
              </label>
              <div className='actions'>
                <Upload choose={image => patch({ image })} />
                {rule.image && <button onClick={() => patch({ image: '' })}>移除图片</button>}
              </div>
              <Gallery selected={rule.image} choose={image => patch({ image })} />
            </>
          ) : (
            <BlockList blocks={blocks} setBlocks={setBlocks} help={help} design={(index, canvas) => open({ index, canvas })} />
          )}
        </div>
        <MessagePreview
          blocks={blocks}
          values={values}
          updateSamples={updateSamples}
          title={rule.trigger || '触发词'}
          literal={rule.blocks ? undefined : [rule.text, rule.automatic ? values['help.commands'] : ''].filter(Boolean).join('\n')}
        />
      </div>
      {design && (
        <Designer
          initial={design.canvas}
          values={values}
          sample={updateSamples}
          cancel={() => open(undefined)}
          apply={canvas => {
            const block: ReplyBlock = { type: 'canvas', canvas };
            if (design.replace) setBlocks([block, ...legacy.filter(b => b.type === 'image')]);
            else replace(design.index, block);
            open(undefined);
          }}
        />
      )}
      <div className='row footer saveBar'>
        <label>
          <input type='checkbox' checked={rule.enabled} onInput={e => patch({ enabled: e.currentTarget.checked })} /> 启用{help ? '帮助菜单' : '指令'}
        </label>
        <button className='primary' disabled={busy || !rule.trigger.trim() || !blocks.length} onClick={submit}>
          保存{help ? '菜单' : '指令'}
        </button>
      </div>
    </>
  );
}

export default function Commands({ help = false, test }: { help?: boolean; test?: (trigger: string) => void }) {
  const { state, save, busy } = useConsole();
  const [editing, edit] = useState<number | null>(null);
  const [query, search] = useState('');
  const matches = (s: string) => s.toLowerCase().includes(query.toLowerCase());
  if (help)
    return (
      <section className='card'>
        <h2>帮助菜单</h2>
        <p>自动目录按用户和会话权限筛选。移除目录变量可改为固定图文。</p>
        <Editor help index={state.rules.findIndex(r => r.help)} close={() => {}} />
      </section>
    );
  const rules = state.rules
    .map((rule, i) => ({ rule, i }))
    .filter(({ rule: r }) => matches([r.trigger, ...r.aliases, r.text, ...(r.blocks?.map(b => (b.type === 'text' ? b.text : '')) ?? [])].join(' ')));
  const commands = state.commands.filter(c => matches([c.app, c.trigger, c.description].join(' ')));
  return (
    <>
      <div className='row toolbar'>
        <input type='search' placeholder='搜索指令、别名或应用' value={query} onInput={e => search(e.currentTarget.value)} />
        <button className='primary' onClick={() => edit(-1)}>
          ＋ 新增指令
        </button>
      </div>
      <section className='card'>
        <h2>自定义指令 · {rules.length}</h2>
        <p>群聊和私聊精确匹配。在中间件之后、插件响应路由之前执行。</p>
        {!rules.length && <p className='empty'>{query ? '没有匹配的指令' : '添加第一条图文回复，或在帮助菜单中设置 /帮助。'}</p>}
        {rules.map(({ rule: r, i }) => (
          <div className='row item' key={i}>
            <div>
              <b>{r.trigger}</b>{' '}
              <small>
                {r.help ? '帮助菜单' : '自定义'} · {r.enabled ? '启用' : '停用'}
              </small>
              <p>{r.aliases.join(' · ')}</p>
            </div>
            <div className='actions'>
              <button onClick={() => test?.(r.trigger)}>测试</button>
              <PermissionButton index={i} title={r.trigger} policy={r.permission} />
              <button onClick={() => edit(i)}>编辑</button>
              <button
                disabled={busy}
                onClick={() =>
                  save(
                    'rules',
                    state.rules.map((a, j) => (i === j ? { ...a, enabled: !a.enabled } : a))
                  )
                }
              >
                {r.enabled ? '停用' : '启用'}
              </button>
              <button
                disabled={busy}
                className='danger'
                onClick={() =>
                  confirm('删除 ' + r.trigger + '？') &&
                  save(
                    'rules',
                    state.rules.filter((_, j) => i !== j)
                  )
                }
              >
                删除
              </button>
            </div>
          </div>
        ))}
      </section>
      <section className='card'>
        <h2>应用指令 · {commands.length}</h2>
        <p>仅展示可枚举路由。插件内部的文本判断无法自动识别。</p>
        {commands.map((c, i) => (
          <div className='row item' key={i}>
            <div>
              <b>{c.trigger}</b>
              <p>{c.description}</p>
            </div>
            <div className='actions'>
              <small>
                {c.app} · {c.kind}
              </small>
              <button onClick={() => test?.(c.kind === '正则' ? '' : c.trigger)}>测试</button>
              <PermissionButton id={c.id} title={c.app + ' · ' + c.trigger} policy={state.permissions[c.id]} />
            </div>
          </div>
        ))}
      </section>
      {editing !== null && (
        <Dialog title={editing < 0 ? '新增指令' : '编辑指令'} close={() => edit(null)}>
          <Editor index={editing} help={!!state.rules[editing]?.help} close={() => edit(null)} />
        </Dialog>
      )}
    </>
  );
}

import { invalidMention } from '../../../../packages/alemonjs/src/application/runtime/console/bubbles';
import { problem, summary } from './FormatFields';
import { useChanged } from './drafts';
import { Collapsible } from '@/components/ui/collapsible';
import { Textarea } from '@/components/ui/textarea';
import { NativeSelect } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useState } from 'preact/hooks';
import type { Destination, Trigger, FlowSample, Operation, ReplyBlock, State } from '@/api/console';
import { ConsoleContext, Dialog, useConsole } from './shared';
import { BlockList } from './BlockList';
import type { Samples } from './CanvasPreview';

type Send = Extract<Operation, { kind: 'send' }>;
export type DraftData = { trigger: Trigger['kind']; input: FlowSample & Destination; examples: Samples; previous: string[] };
function fieldsOf(result: string): Record<string, string | number | boolean> {
  if (!result.trimStart().startsWith('{')) return {};
  try {
    return Object.fromEntries(
      Object.entries(JSON.parse(result)).filter(([key, v]) => /^[\w-]{1,64}$/.test(key) && ['string', 'number', 'boolean'].includes(typeof v))
    ) as Record<string, string | number | boolean>;
  } catch {
    return {};
  }
}

export function ResultSample({ title, example, value, change }: { title: string; example: string; value: string; change: (v: string) => void }) {
  const schema = fieldsOf(example);
  const keys = Object.keys(schema);
  const raw = (
    <label>
      模拟返回 · {title}
      <Input maxLength={2000} value={value} onInput={e => change(e.currentTarget.value)} />
    </label>
  );
  if (!keys.length) return raw;
  const fields = fieldsOf(value);
  function update(key: string, next: string) {
    const typed =
      typeof schema[key] === 'boolean'
        ? next === 'true'
        : typeof schema[key] === 'number' && next !== '' && Number.isFinite(Number(next))
        ? Number(next)
        : next;
    change(JSON.stringify({ ...fields, [key]: typed }));
  }
  return (
    <div className='wfSample'>
      <div className='row'>
        <b>模拟返回 · {title}</b>
        <Button type='button' onClick={() => change(example)}>
          重置
        </Button>
      </div>
      <div className='wfFields'>
        {keys.map(key => (
          <label key={key}>
            {key}
            {typeof schema[key] === 'boolean' ? (
              <NativeSelect value={String(fields[key])} onChange={e => update(key, e.currentTarget.value)}>
                <option>true</option>
                <option>false</option>
              </NativeSelect>
            ) : (
              <Input value={String(fields[key] ?? '')} onInput={e => update(key, e.currentTarget.value)} />
            )}
          </label>
        ))}
      </div>
      <Collapsible label={<>原始数据</>}>{raw}</Collapsible>
    </div>
  );
}
function variables(state: State, { input, examples, previous, trigger }: DraftData) {
  const list = new Map<string, { key: string; title: string; example: string }>();
  function add(key: string, title: string, example: string) {
    list.set(key, { key, title, example });
  }
  let result = '';
  for (const id of previous) {
    const action = state.actions.find(a => a.id === id);
    result = examples[id] ?? action?.example ?? '';
    if (action) add('action:' + id, action.app + ' · ' + action.title, result);
  }
  add('result', '最近一次插件结果', result);
  for (const [key, value] of Object.entries(fieldsOf(result))) add('result.' + key, '结果字段 · ' + key, String(value));
  add('platform', '平台', input.platform);
  add('botId', '机器人 ID', input.botId);
  add('targetId', '目标 ID', input.targetId);
  add('scope', '会话类型', input.scope);
  add('trigger', '触发方式', trigger);
  if (trigger === 'webhook') for (const [key, v] of Object.entries(fieldsOf(input.body ?? ''))) add('payload.' + key, '请求字段 · ' + key, String(v));
  add('time', '时间', input.date.slice(11, 16));
  add('time.date', '日期', new Date(input.date).toLocaleDateString('zh-CN'));
  return Array.from(list.values());
}
function Compose({ node, context, apply, close }: { node: Send; context: DraftData; apply: (v: Send) => void; close: () => void }) {
  const console = useConsole();
  const { input } = context;
  const choices = variables(console.state, context);
  const [blocks, set] = useState<ReplyBlock[]>(node.blocks ?? [{ type: 'text', text: node.text ?? '' }]);
  const [values, sample] = useState<Samples>(() => ({
    ...Object.fromEntries(choices.map(v => [v.key, v.example])),
    'bot.id': input.botId
  }));
  const guard = useChanged(blocks);

  const privateChat = ['c2c', 'direct'].includes(input.scope);
  const valid = blocks.length && !blocks.some(b => problem(b) || invalidMention(b, privateChat));
  return (
    <ConsoleContext.Provider value={{ ...console, state: { ...console.state, variables: choices } }}>
      <Dialog title='工作流 · 图文消息' close={guard(close)}>
        <div className='message-settings'>
          <div className='stack'>
            <p>{context.previous.length ? '文字和设计图可插入插件结果。字段来自模拟返回值。' : '要使用动态结果，请在发送前添加「调用插件」。'}</p>
            <BlockList values={values} blocks={blocks} setBlocks={set} sample={sample} timer workflow privateChat={privateChat} />
          </div>
        </div>
        <div className='row footer saveBar'>
          <small>{valid ? '应用到当前草稿，保存任务后生效。' : '请补全消息块，请为提及积木指定用户 ID。'}</small>
          <Button
            variant='default'
            disabled={!valid || console.busy}
            onClick={() => {
              apply({ kind: 'send', blocks });
              close();
            }}
          >
            应用图文
          </Button>
        </div>
      </Dialog>
    </ConsoleContext.Provider>
  );
}
export function FlowMessage({ node, context, apply }: { node: Send; context: DraftData; apply: (v: Send) => void }) {
  const [editing, edit] = useState(false);
  return (
    <>
      {node.blocks ? (
        <div className='wfParts'>
          {node.blocks.map((b, i) => (
            <span key={i}>{summary(b)}</span>
          ))}
        </div>
      ) : (
        <Textarea
          aria-label='发送内容'
          rows={2}
          placeholder='输入消息，可使用 {{result}}'
          value={node.text ?? ''}
          onInput={e => apply({ ...node, text: e.currentTarget.value })}
        />
      )}
      <Button variant='secondary' className='designCall' onClick={() => edit(true)}>
        编辑图文{node.blocks ? ' · ' + node.blocks.length + ' 块' : ''} ↗
      </Button>
      {editing && <Compose node={node} context={context} apply={apply} close={() => edit(false)} />}
    </>
  );
}

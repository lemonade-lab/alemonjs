import { useState } from 'react';
import { createPortal } from 'react-dom';
import type { FlowSample, Operation, ReplyBlock, ReplyCanvas, State } from '@/api/console';
import { ConsoleContext, Dialog, useConsole } from './shared';
import { BlockList, MessagePreview } from './BlockList';
import { Designer } from './Designer';
import type { Samples } from './CanvasPreview';

type Send = Extract<Operation, { kind: 'send' }>;
export type DraftData = { trigger: string; input: FlowSample; examples: Samples; previous: string[]; timer: boolean };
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
      <input maxLength={2000} value={value} onChange={e => change(e.target.value)} />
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
        <button type='button' onClick={() => change(example)}>
          重置
        </button>
      </div>
      <div className='wfFields'>
        {keys.map(key => (
          <label key={key}>
            {key}
            {typeof schema[key] === 'boolean' ? (
              <select value={String(fields[key])} onChange={e => update(key, e.target.value)}>
                <option>true</option>
                <option>false</option>
              </select>
            ) : (
              <input value={String(fields[key] ?? '')} onChange={e => update(key, e.target.value)} />
            )}
          </label>
        ))}
      </div>
      <details>
        <summary>原始数据</summary>
        {raw}
      </details>
    </div>
  );
}
function variables(state: State, { input, examples, previous, timer, trigger }: DraftData) {
  const list = new Map<string, { key: string; title: string; example: string }>();
  function add(key: string, title: string, example: string) {
    list.set(key, { key, title, example });
  }
  let result = '';
  for (const id of previous) {
    const action = state.actions.find(a => a.id === id);
    result = examples[id] ?? action?.example ?? '';
    if (action) add(id.startsWith('plugin:') ? id : 'action:' + id, action.app + ' · ' + action.title, result);
  }
  add('result', '最近一次插件结果', result);
  for (const [key, value] of Object.entries(fieldsOf(result))) add('result.' + key, '结果字段 · ' + key, String(value));
  if (!timer) {
    add('userName', '昵称', input.userName || (trigger === 'message' ? '' : input.userId));
    add('userId', '用户 ID', input.userId);
    add('text', '触发消息', input.text);
    add('mention', '是否提及', String(input.mention));
    add('master', '是否主人', 'false');
  }
  add('platform', '平台', input.platform);
  add('botId', '机器人 ID', input.botId);
  add('targetId', '目标 ID', input.targetId);
  add('scope', '会话类型', input.scope);
  add('trigger', '触发方式', trigger);
  if (trigger === 'webhook') for (const [key, v] of Object.entries(fieldsOf(input.body ?? ''))) add('payload.' + key, '请求字段 · ' + key, String(v));
  if (trigger === 'join' || trigger === 'leave') add('guildId', '群组 ID', input.guildId || input.targetId);

  add('time', '时间', input.date.slice(11, 16));
  add('time.date', '日期', new Date(input.date).toLocaleDateString('zh-CN'));
  return Array.from(list.values());
}
function Compose({ node, context, apply, close }: { node: Send; context: DraftData; apply: (v: Send) => void; close: () => void }) {
  const console = useConsole();
  const { timer, input } = context;
  const choices = variables(console.state, context);
  const [blocks, set] = useState<ReplyBlock[]>(node.blocks ?? [{ type: 'text', text: node.text ?? '' }]);
  const [design, open] = useState<{ index: number; canvas: ReplyCanvas }>();
  const [values, sample] = useState<Samples>(() => ({
    ...Object.fromEntries(choices.map(v => [v.key, v.example])),
    'user.name': timer ? '访客' : input.userName || input.userId,
    'user.id': timer ? '' : input.userId,
    'message.text': timer ? '' : input.text,
    avatar: input.avatar ?? '',
    'bot.id': input.botId
  }));
  const valid = blocks.length && blocks.every(b => (b.type === 'text' ? b.text.trim() : b.type === 'image' ? b.image : b.type !== 'mention' || !timer));
  return (
    <ConsoleContext.Provider value={{ ...console, state: { ...console.state, variables: choices } }}>
      <Dialog title='工作流 · 图文消息' close={close}>
        <div className='editor'>
          <div className='stack'>
            <div className='row'>
              <b>消息内容</b>
              <small>{blocks.length} / 16</small>
            </div>
            <p>{context.previous.length ? '文字和设计图可插入插件结果。字段来自模拟返回值。' : '要使用动态结果，请在发送前添加「调用插件」。'}</p>
            <BlockList values={values} blocks={blocks} setBlocks={set} design={(index, canvas) => open({ index, canvas })} timer={timer} workflow />
          </div>
          <MessagePreview
            blocks={blocks}
            values={values}
            updateSamples={sample}
            title={
              context.trigger === 'message'
                ? input.text
                : context.trigger === 'webhook'
                ? 'Webhook'
                : timer
                ? '定时发送 · ' + input.targetId
                : context.trigger === 'join'
                ? '成员入群'
                : '成员退群'
            }
            workflow
          />
        </div>
        <div className='row footer'>
          <small>{valid ? '应用到当前草稿，保存任务后生效。' : '请补全消息块，当前触发器须有发送者才能 @。'}</small>
          <button
            className='primary'
            disabled={!valid || console.busy}
            onClick={() => {
              apply({ kind: 'send', blocks });
              close();
            }}
          >
            应用图文
          </button>
        </div>
      </Dialog>
      {design && (
        <Designer
          workflow
          initial={design.canvas}
          values={values}
          sample={sample}
          cancel={() => open(undefined)}
          apply={canvas => {
            const next = blocks.slice();
            next[design.index] = { type: 'canvas', canvas };
            set(next);
            open(undefined);
          }}
        />
      )}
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
            <span key={i}>
              {b.type === 'text'
                ? b.text
                : b.type === 'canvas'
                ? '设计图 · ' + b.canvas.width + ' × ' + b.canvas.height
                : b.type === 'mention'
                ? '@发送者'
                : '图片'}
            </span>
          ))}
        </div>
      ) : (
        <textarea
          aria-label='发送内容'
          rows={2}
          placeholder='输入消息，可使用 {{result}}'
          value={node.text ?? ''}
          onChange={e => apply({ ...node, text: e.target.value })}
        />
      )}
      <button className='designCall' onClick={() => edit(true)}>
        编辑图文{node.blocks ? ' · ' + node.blocks.length + ' 块' : ''} ↗
      </button>
      {editing && createPortal(<Compose node={node} context={context} apply={apply} close={() => edit(false)} />, document.body)}
    </>
  );
}

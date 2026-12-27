import { useState } from 'preact/hooks';
import type { EventReply, ReplyCanvas, ReplyBlock } from '@/api/console';
import { ConsoleContext, Dialog, useConsole } from './shared';
import { BlockList, MessagePreview } from './BlockList';
import { Designer } from './Designer';

function Edit({ initial, close }: { initial: EventReply; close: () => void }) {
  const context = useConsole();
  const { state, busy, save } = context;
  const [enabled, enable] = useState(initial.enabled);
  const [forward, pass] = useState(initial.forward);
  const [blocks, setBlocks] = useState<ReplyBlock[]>(initial.blocks.length ? initial.blocks : [{ type: 'text', text: '' }]);
  const [design, open] = useState<{ index: number; canvas: ReplyCanvas }>();
  const variables = state.variables.filter(
    v => !v.key.startsWith('plugin:') && v.key !== 'help.commands' && (v.key !== 'message.text' || initial.event.includes('message.'))
  );
  const [values, sample] = useState(() => Object.fromEntries(variables.map(v => [v.key, v.example])));
  const content = blocks.filter(b => b.type !== 'text' || b.text.trim());
  const title = state.eventNames[initial.event];
  async function submit() {
    if (await save('event-reply', { event: initial.event, enabled, forward, blocks: content })) close();
  }
  return (
    <ConsoleContext.Provider value={{ ...context, state: { ...state, variables } }}>
      <Dialog title={title} close={close}>
        <div className='editor'>
          <div className='stack'>
            <div className='row'>
              <label>
                <input type='checkbox' checked={enabled} onInput={e => enable(e.currentTarget.checked)} /> 启用响应
              </label>
              <label>
                <input type='checkbox' checked={forward} onInput={e => pass(e.currentTarget.checked)} /> 继续传递事件
              </label>
            </div>
            <p className={enabled && !forward ? 'warn' : ''}>
              {!enabled ? '未启用时，事件按原流程处理。' : forward ? '回复后继续交给插件和工作流处理。' : '阻止后续插件、工作流和指令处理，即使回复发送失败。'}
            </p>
            <BlockList blocks={blocks} setBlocks={setBlocks} design={(index, canvas) => open({ index, canvas })} />
          </div>
          {content.length ? (
            <MessagePreview
              blocks={content}
              values={values}
              updateSamples={sample}
              title={title}
              hint='预览使用示例值。实际发送取决于平台是否支持回复该事件。'
            />
          ) : (
            <aside className='preview'>
              <small>消息预览</small>
              <p>{enabled && !forward ? '静默拦截，不发送消息。' : '未设置回复消息。'}</p>
            </aside>
          )}
        </div>
        {design && (
          <Designer
            initial={design.canvas}
            values={values}
            sample={sample}
            cancel={() => open(undefined)}
            apply={canvas => {
              const next = blocks.slice();
              next[design.index] = { type: 'canvas', canvas };
              setBlocks(next);
              open(undefined);
            }}
          />
        )}
        <div className='row footer saveBar'>
          <small>适用于所有平台和机器人</small>
          <button className='primary' disabled={busy} onClick={submit}>
            保存响应
          </button>
        </div>
      </Dialog>
    </ConsoleContext.Provider>
  );
}
export default function EventReplies() {
  const { state } = useConsole();
  const [editing, edit] = useState<EventReply>();
  const [query, search] = useState('');
  const events = Object.entries(state.eventNames).filter(([key, name]) => (name + key).includes(query.trim().toLowerCase()));
  return (
    <section className='card'>
      <div className='row'>
        <h2>事件响应 · {state.responses.filter(r => r.enabled).length} 已启用</h2>
        <input type='search' aria-label='搜索事件' placeholder='搜索事件名称或标识' value={query} onInput={e => search(e.currentTarget.value)} />
      </div>
      <p>每种事件可设置一条全局回复。关闭「继续传递事件」可阻止插件重复响应，回复留空则静默拦截。</p>
      {!events.length && <p className='empty'>没有匹配的事件</p>}
      {events.map(([event, name]) => {
        const rule = state.responses.find(r => r.event === event) ?? { event, enabled: false, forward: true, blocks: [] };
        return (
          <div key={event} className='row item'>
            <div>
              <b>{name}</b> <small>{event}</small>
            </div>
            <div className='actions'>
              <small>{!rule.enabled ? '未启用' : rule.forward ? '已启用 · 继续传递' : rule.blocks.length ? '已启用 · 阻止传递' : '静默拦截'}</small>
              <button aria-label={'编辑' + name} onClick={() => edit(rule)}>
                编辑
              </button>
            </div>
          </div>
        );
      })}
      {editing && <Edit initial={editing} close={() => edit(undefined)} />}
    </section>
  );
}

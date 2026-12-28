import { problem, summary } from './FormatFields';
import { Item, ItemContent, ItemActions } from '@/components/ui/item';
import { useChanged } from './drafts';
import { Empty } from '@/components/ui/empty';
import { FilterBar, SearchInput } from '@/components/ui/input-group';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Pencil } from 'lucide-preact';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { useState } from 'preact/hooks';
import type { EventReply, ReplyBlock } from '@/api/console';
import { ConsoleContext, Dialog, useConsole } from './shared';
import { BlockList } from './BlockList';

function Edit({ initial, close }: { initial: EventReply; close: () => void }) {
  const context = useConsole();
  const { state, busy, save } = context;
  const [enabled, enable] = useState(initial.enabled);

  const [forward, pass] = useState(initial.forward);
  const [blocks, setBlocks] = useState<ReplyBlock[]>(initial.blocks);
  const variables = state.variables.filter(
    v => !v.key.startsWith('plugin:') && v.key !== 'help.commands' && (v.key !== 'message.text' || initial.event.includes('message.'))
  );
  const [values, sample] = useState(() => Object.fromEntries(variables.map(v => [v.key, v.example])));
  const guard = useChanged([enabled, forward, blocks]);
  const content = blocks.filter(b => b.type !== 'text' || b.text.trim());
  const title = state.eventNames[initial.event];
  async function submit() {
    if (await save('event-reply', { event: initial.event, enabled, forward, blocks: content })) close();
  }
  return (
    <ConsoleContext.Provider value={{ ...context, state: { ...state, variables } }}>
      <Dialog title={title} close={guard(close)}>
        <div className='message-settings'>
          <div className='stack'>
            <div className='row'>
              <label className='actions'>
                <Switch checked={enabled} onCheckedChange={enable} />
                启用响应
              </label>
              <ToggleGroup
                label='事件传递'
                value={forward ? 'pass' : 'stop'}
                items={[
                  { label: '继续传递', value: 'pass' },
                  { label: '阻止传递', value: 'stop' }
                ]}
                onValueChange={value => pass(value === 'pass')}
              />
            </div>
            <p className={enabled && !forward ? 'warn' : ''}>
              {!enabled ? '未启用时，事件按原流程处理。' : forward ? '回复后继续交给插件处理。' : '阻止后续插件和指令处理，即使回复发送失败。'}
            </p>
            <BlockList values={values} blocks={blocks} setBlocks={setBlocks} sample={sample} />
          </div>
          {!content.length && enabled && !forward && <small>静默拦截，不发送消息。</small>}
        </div>
        <div className='row footer saveBar'>
          <small>适用于所有平台和机器人</small>
          <Button variant='default' disabled={busy || content.some(problem)} onClick={submit}>
            保存响应
          </Button>
        </div>
      </Dialog>
    </ConsoleContext.Provider>
  );
}
export default function EventReplies() {
  const { state } = useConsole();
  const [editing, edit] = useState<EventReply>();
  const [query, search] = useState('');
  const [activeOnly, filter] = useState(false);
  const byEvent = new Map(state.responses.map(rule => [rule.event, rule]));
  const events = Object.entries(state.eventNames).filter(
    ([key, name]) => (!activeOnly || byEvent.get(key)?.enabled) && (name + key).toLowerCase().includes(query.trim().toLowerCase())
  );
  return (
    <Card>
      <div className='row'>
        <div className='actions'>
          <h2>事件响应 · {events.length}</h2>
          <Badge variant='secondary'>{state.responses.filter(r => r.enabled).length} 已启用</Badge>
        </div>
        <FilterBar
          active={activeOnly}
          reset={() => {
            filter(false);
            search('');
          }}
        >
          <SearchInput aria-label='搜索事件' placeholder='搜索事件名称或标识' value={query} onValueChange={search} />
          <label className='actions'>
            <Switch checked={activeOnly} onCheckedChange={filter} />
            仅已启用
          </label>
        </FilterBar>
      </div>
      <p>每种事件可设置一条全局回复。选择「阻止传递」可避免插件重复回复。此时留空消息即可静默拦截。</p>
      {!events.length && <Empty>没有匹配的事件</Empty>}
      {events.map(([event, name]) => {
        const rule = byEvent.get(event) ?? { event, enabled: false, forward: true, blocks: [] };
        return (
          <Item key={event}>
            <ItemContent>
              <b>{name}</b> <small>{event}</small>
              {!!rule.blocks.length && <p className='line-clamp-1 text-sm'>{rule.blocks.map(summary).join(' ')}</p>}
            </ItemContent>
            <ItemActions className='event-actions'>
              <Badge variant={!rule.enabled ? 'outline' : rule.forward ? 'success' : 'secondary'}>
                {!rule.enabled ? '未启用' : rule.forward ? '已启用 · 继续传递' : rule.blocks.length ? '已启用 · 阻止传递' : '静默拦截'}
              </Badge>
              <Button size='sm' aria-label={'编辑' + name} onClick={() => edit(rule)}>
                <Pencil aria-hidden='true' /> 编辑
              </Button>
            </ItemActions>
          </Item>
        );
      })}
      {editing && <Edit initial={editing} close={() => edit(undefined)} />}
    </Card>
  );
}

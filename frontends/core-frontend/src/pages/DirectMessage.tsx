import { useState } from 'preact/hooks';
import { Button } from '@/components/ui/button';
import type { ReplyBlock } from '@/api/console';
import { ConsoleContext, Dialog, useConsole } from './shared';
import { useChanged } from './drafts';
import { BlockList } from './BlockList';
import { problem } from './FormatFields';
import type { Samples } from './CanvasPreview';

type Props = {
  bot: { Platform: string; BotId: string };
  target: { id: string; name: string };
  privateChat: boolean;
  members?: import('./Markdown').MemberSource;
  busy: boolean;
  message: string;
  close: () => void;
  send: (blocks: ReplyBlock[]) => Promise<void>;
};
export default function DirectMessage({ bot, target, privateChat, members, busy, message, close, send }: Props) {
  const context = useConsole();
  const [blocks, set] = useState<ReplyBlock[]>([]);
  const variables = [
    { key: 'platform', title: '平台', example: bot.Platform },
    { key: 'bot.id', title: '机器人 ID', example: bot.BotId },
    { key: 'target.id', title: '目标 ID', example: target.id }
  ];
  const [values, sample] = useState<Samples>(() => Object.fromEntries(variables.map(v => [v.key, v.example])));
  const guard = useChanged(blocks);

  const title = privateChat ? '发送私信' : '发送群消息';
  const locked = busy || context.busy;
  return (
    <ConsoleContext.Provider value={{ ...context, state: { ...context.state, variables } }}>
      <Dialog title={title} close={guard(() => !locked && close())}>
        <p>
          {bot.Platform} · {bot.BotId} → {target.name} · {target.id}
        </p>
        <fieldset className='saving-fields contents' disabled={locked}>
          <div className='message-settings'>
            <div className='stack'>
              <BlockList members={members} values={values} blocks={blocks} setBlocks={set} sample={sample} timer privateChat={privateChat} />
            </div>
          </div>
          {message && (
            <p role='alert' className='warn'>
              {message}
            </p>
          )}
          <div className='row footer saveBar'>
            <small>确认后立即发送</small>
            <Button variant='default' disabled={locked || !blocks.length || blocks.some(problem)} onClick={() => send(blocks)}>
              {busy ? '发送中…' : '确认' + title}
            </Button>
          </div>
        </fieldset>
      </Dialog>
    </ConsoleContext.Provider>
  );
}

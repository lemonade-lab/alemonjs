import type { ReplyBlock } from '../../types/console-design';
import type { ActionTarget } from '../../types';
import { composeBubbles, directFormat } from '../runtime/console/blocks';
import { check, validateBlocks } from '../runtime/console/storage';
import { invalidMention } from '../runtime/console/bubbles';

export function validateSocialBlocks(input: unknown, privateChat: boolean): ReplyBlock[] {
  const blocks = validateBlocks(input);

  check(!blocks.some(b => invalidMention(b, privateChat)), '主动群消息只能提及指定用户，私信不支持提及');

  return blocks;
}
export async function prepareMessages(platform: string, destination: ActionTarget, input: ReplyBlock[]) {
  const blocks = validateSocialBlocks(input, destination.scope === 'c2c' || destination.scope === 'direct');
  const values = { 'bot.id': destination.BotId ?? '', platform, 'target.id': destination.targetId };
  const messages = await composeBubbles(blocks, values, { platform, direct: true });

  check(messages.length, '消息内容为空');
  const queue = [];

  for (const { format } of messages) { queue.push(await directFormat(format, platform, destination)); }

  return queue;
}

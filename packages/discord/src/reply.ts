import type { MESSAGE_CREATE_TYPE } from './sdk/message/MESSAGE_CREATE';

export function discordReply(event: MESSAGE_CREATE_TYPE) {
  const ref = event.message_reference;
  const msg = event.referenced_message;

  if (
    event.type !== 19
    || !ref
    || (ref.type !== null && ref.type !== undefined && ref.type !== 0)
    || !event.channel_id
    || ref.channel_id !== event.channel_id
    || (ref.guild_id !== null && ref.guild_id !== undefined && ref.guild_id !== event.guild_id)
    || typeof ref.message_id !== 'string'
    || !/^\d+$/.test(ref.message_id)
    || ref.message_id === event.id
    || (msg && (msg.id !== ref.message_id || msg.channel_id !== event.channel_id))
  ) { return {}; }

  return { ReplyId: ref.message_id, ReplyUserId: msg?.author?.id };
}

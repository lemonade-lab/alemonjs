type TelegramReply = {
  chat?: { id?: number };
  message_id?: number;
  message_thread_id?: number;
  from?: { id?: number };
  sender_chat?: unknown;
};

export function telegramReply(event: TelegramReply & { reply_to_message?: TelegramReply }) {
  const msg = event.reply_to_message;

  if (
    !msg
    || !event.chat?.id
    || event.chat.id !== msg.chat?.id
    || (msg.message_thread_id !== null && msg.message_thread_id !== undefined && event.message_thread_id !== msg.message_thread_id)
    || !Number.isSafeInteger(msg.message_id)
    || !(msg.message_id > 0)
    || msg.message_id === event.message_id
  ) { return {}; }

  return {
    ReplyId: String(msg.message_id),
    ReplyUserId: !msg.sender_chat && msg.from?.id ? String(msg.from.id) : undefined
  };
}

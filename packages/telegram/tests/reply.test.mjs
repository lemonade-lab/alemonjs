import assert from 'node:assert/strict';
import test from 'node:test';
import { telegramReply } from '../lib/reply.js';

test('Telegram 不引用跨群或跨主题消息，匿名作者不当成普通用户', () => {
  const msg = { chat: { id: -10 }, message_thread_id: 5, message_id: 8, from: { id: 7 } };
  const event = { ...msg, message_id: 9, reply_to_message: msg };
  assert.deepEqual(telegramReply(event), { ReplyId: '8', ReplyUserId: '7' });
  for (const patch of [{ chat: { id: -9 } }, { message_thread_id: 3 }, { reply_to_message: null }]) assert.deepEqual(telegramReply({ ...event, ...patch }), {});
  assert.equal(telegramReply({ ...event, reply_to_message: { ...msg, sender_chat: {} } }).ReplyUserId, undefined);
});

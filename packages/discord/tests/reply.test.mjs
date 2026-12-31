import assert from 'node:assert/strict';
import test from 'node:test';
import { discordReply } from '../lib/reply.js';

test('Discord 只保留同频道回复，不把转发、串群或错配消息当成引用', () => {
  const ref = { guild_id: '1', channel_id: '2', message_id: '3' };
  const e = {
    type: 19,
    guild_id: '1',
    channel_id: '2',
    id: '5',
    message_reference: ref,
    referenced_message: { id: '3', channel_id: '2', author: { id: '4' } }
  };
  assert.deepEqual(discordReply(e), { ReplyId: '3', ReplyUserId: '4' });
  for (const patch of [{ channel_id: '6' }, { guild_id: '6' }, { type: 0 }, { message_reference: { ...ref, type: 1 } }, { referenced_message: { id: '6' } }])
    assert.deepEqual(discordReply({ ...e, ...patch }), {});
});

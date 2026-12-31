import test from 'node:test';
import assert from 'node:assert/strict';
import { sendTelegram } from '../lib/send.js';
import { ResultCode } from 'alemonjs';

test('相册必须收到每张图片的消息编号', async () => {
  const format = [1, 2].map(i => ({ type: 'Image', value: Buffer.from([i]) }));
  for (const ids of [[1], [1, undefined], [1, 2]]) {
    const client = { sendMediaGroup: async () => ids.map(message_id => ({ message_id })) };
    const results = await sendTelegram(client, '-1', format);
    assert.equal(results[0].code, ids[1] ? ResultCode.Ok : ResultCode.Fail);
  }
});

test('带标题和按钮的单图必须取得消息编号，空回执不能记成功', async () => {
  const format = [
    { type: 'Image', value: Buffer.from([1]) },
    { type: 'Text', value: '通知' },
    { type: 'BT.group', value: [{ value: [{ value: '查看', options: { type: 'link', data: 'https://example.org' } }] }] }
  ];
  let options;
  const client = {
    sendPhoto: async (_, __, o) => {
      options = o;
      return { message_id: 123 };
    }
  };
  assert.equal((await sendTelegram(client, '-1', format))[0].code, ResultCode.Ok);
  assert.equal(options.caption, '通知');
  assert.equal(options.reply_markup.inline_keyboard[0][0].url, 'https://example.org');
  assert.equal((await sendTelegram({ sendPhoto: async () => ({}) }, '-1', format))[0].code, ResultCode.Fail);
});

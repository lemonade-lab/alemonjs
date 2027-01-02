import { createResult, ResultCode, type DataEnums, type DataButtonGroup } from 'alemonjs';
import { getBufferByURL } from 'alemonjs/utils';
import { readFile } from 'node:fs/promises';
import type TelegramClient from 'node-telegram-bot-api';
import { formatTelegramContent } from './format';

const isButtons = (part: DataEnums): part is DataButtonGroup => part.type === 'BT.group' || part.type === 'ButtonGroup';

function keyboard(groups: DataButtonGroup[]) {
  const rows = groups
    .flatMap(group => group.value)
    .map(row => row.value.map(button => {
        const options = button.options;
        const text = button.value;
        const data = options?.data ?? text;

        if (!text || !data || options?.permission) { throw new Error('Telegram 按钮需要文字和有效操作，且不支持指定权限'); }
        if (options?.type === 'link') {
          if (!/^(https?:|tg:)\/\//i.test(data)) { throw new Error('Telegram 按钮链接无效'); }

          return { text, url: data };
        }
        if (Buffer.byteLength(data) > 64) { throw new Error('Telegram 按钮回调数据不能超过 64 字节'); }

        return { text, callback_data: data };
      })
    )
    .filter(row => row.length);

  return rows.length ? { inline_keyboard: rows } : undefined;
}

async function imageBytes(item: Extract<DataEnums, { type: 'Image' | 'ImageFile' | 'ImageURL' }>) {
  const value = item.value;

  if (Buffer.isBuffer(value)) { return value; }
  if (item.type === 'ImageFile') { return await readFile(value); }
  if (item.type === 'ImageURL' || /^https?:\/\//i.test(value)) { return await getBufferByURL(value); }
  if (value.startsWith('file://')) { return await readFile(value.slice(7)); }

  return Buffer.from(value.replace(/^base64:\/\//, ''), 'base64');
}

export async function sendTelegram(client: TelegramClient, chatId: string | number, format: DataEnums[], hide?: boolean | number, action = 'message.send') {
  try {
    const images = format.filter(
      (i): i is Extract<DataEnums, { type: 'Image' | 'ImageFile' | 'ImageURL' }> => i.type === 'Image' || i.type === 'ImageFile' || i.type === 'ImageURL'
    );
    const markup = keyboard(format.filter(isButtons));
    const content = formatTelegramContent(
      format.filter(i => !isButtons(i)),
      hide
    );

    if (images.length > 10 || (images.length > 1 && markup)) { throw new Error('Telegram 相册最多 10 张图片，按钮组请另发一条消息'); }
    if (images.length) {
      const data = await Promise.all(images.map(imageBytes));

      if (data.some(image => !image?.length)) { throw new Error('Telegram 图片为空'); }
      if (data.length > 1) {
        // The SDK accepts Buffer uploads via _formatSendData, despite the older string-only type.
        const media = data.map((image, index) => ({ type: 'photo' as const, media: image, ...(!index && content && { caption: content }) }));
        const messages = await client.sendMediaGroup(chatId, media as unknown as TelegramClient.InputMedia[]);

        if (!Array.isArray(messages) || messages.length !== media.length || messages.some(m => !m?.message_id)) { throw Error('Telegram 未确认完整相册'); }

        return messages.map(m => createResult(ResultCode.Ok, action, m));
      }
      const options = { ...(content && { caption: content }), ...(markup && { reply_markup: markup }) };
      const photo = await client.sendPhoto(chatId, data[0], content || markup ? options : undefined);

      if (!photo?.message_id) { throw Error('Telegram 未确认图片消息'); }

      return [createResult(ResultCode.Ok, action, photo)];
    }
    if (!content && !markup) { return action === 'message.send' ? [] : [createResult(ResultCode.Fail, '消息内容为空', null)]; }
    const result = await client.sendMessage(chatId, content || '请选择', markup ? { reply_markup: markup } : undefined);

    if (!result?.message_id) { throw Error('Telegram 未确认文本或按钮消息'); }

    return [createResult(ResultCode.Ok, action, result)];
  } catch (error) {
    return [createResult(ResultCode.Fail, error?.response?.data ?? error?.message ?? error, null)];
  }
}

import type { DataEnums } from 'alemonjs';
import { FileBox } from 'file-box';
import { formatWechatText } from './format.js';

export async function sendFormat(conversation: { say: (message: unknown) => Promise<unknown> }, format: DataEnums[] = []) {
  const parts: (string | FileBox)[] = [];
  let text = '';

  for (const item of format) {
    if (item.type !== 'Image' && item.type !== 'ImageURL' && item.type !== 'ImageFile') {
      text += formatWechatText([item]);
      continue;
    }
    if (text) { parts.push(text); }
    text = '';
    const image = item.value;

    if (item.type === 'ImageFile') { parts.push(FileBox.fromFile(image)); } else if (Buffer.isBuffer(image)) { parts.push(FileBox.fromBuffer(image, 'image.png')); } else if (/^https?:\/\//i.test(image)) { parts.push(FileBox.fromUrl(image)); } else if (image.startsWith('file://')) { parts.push(FileBox.fromFile(image.slice(7))); } else if (image.startsWith('base64://')) { parts.push(FileBox.fromBase64(image.slice(9), 'image.png')); } else { throw new Error('微信图片来源无效'); }
  }
  if (text) { parts.push(text); }
  if (!parts.length) { throw new Error('消息内容为空或包含暂不支持的格式'); }
  const results: unknown[] = [];

  for (const part of parts) { results.push(await conversation.say(part)); }

  return results;
}

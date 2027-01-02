import { createResult, ResultCode, type DataEnums } from 'alemonjs';
import { formatKookContent } from './format.js';

// KOOK sends image and KMarkdown separately. Prepare the whole sequence before posting.
export async function sendKook(
  format: DataEnums[],
  hide: boolean | number | undefined,
  upload: (items: DataEnums[]) => Promise<string | null>,
  post: (type: 2 | 9, content: string) => Promise<unknown>,
  label: string
) {
  const results = [];

  try {
    const parts: { type: 2 | 9; content: string }[] = [];
    let pending: DataEnums[] = [];
    const flush = () => {
      if (!pending.length) { return; }
      const content = formatKookContent(pending, hide);

      if (content) { parts.push({ type: 9, content }); }
      pending = [];
    };

    for (const item of format ?? []) {
      if (item.type === 'Image' || item.type === 'ImageFile' || item.type === 'ImageURL') {
        flush();
        const url = await upload([item]);

        if (!url) { throw new Error('KOOK 图片上传失败'); }
        parts.push({ type: 2, content: url });
      } else { pending.push(item); }
    }
    flush();
    for (const part of parts) { results.push(createResult(ResultCode.Ok, label, await post(part.type, part.content))); }
  } catch (error) {
    results.push(createResult(ResultCode.Fail, label, error));
  }

  return results;
}

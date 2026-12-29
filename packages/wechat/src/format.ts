import type { DataEnums } from 'alemonjs';
import { markdownToPlainText } from 'alemonjs/markdown';

/** Wechaty 的 say 使用纯文本，按输入顺序保留引用及其子节点。 */
export const formatWechatText = (format: DataEnums[] = []): string => {
  return format
    .map(item => {
      switch (item.type) {
        case 'Text':
        case 'Mention':
        case 'MarkdownOriginal':
          return String(item.value);
        case 'Markdown':
          return markdownToPlainText(item.value);
        case 'BT.group':
        case 'ButtonGroup':
          return item.value
            .map(row =>
              row.value.map(button => (button.options?.type === 'link' ? button.value + ' (' + button.options.data + ')' : '[' + button.value + ']')).join(' ')
            )
            .join('\n');
        case 'Select':
          return item.value.map(option => option.label).join(' / ');
        case 'Embed':
          return [item.value.title, item.value.description, item.value.url, ...(item.value.fields ?? []).map(f => f.name + ' ' + f.value)]
            .filter(Boolean)
            .join('\n');
        case 'Link':
          return item.options?.link ? `${item.value} (${item.options.link})` : item.value;
        default:
          return '';
      }
    })
    .join('');
};

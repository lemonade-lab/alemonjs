import { joinMarkdownParts, renderMarkdownBlockquote } from 'alemonjs/markdown';
import type { DataEnums, DataMarkDown } from 'alemonjs';

export type QQMarkdownContext = 'group' | 'c2c' | 'guild';

type Recipient = { UserId: string; UserName?: string };

// QQ 私聊拒绝原生提及。昵称是外部输入，不能让它在 Markdown 中变成标签或链接。
export const c2cMention = (id?: string, recipient?: Recipient): string => {
  if (!id || id === 'everyone' || id === 'all') {
    return '';
  }
  if (id !== recipient?.UserId && /^[a-zA-Z0-9_-]+$/.test(id)) {
    return '@' + id;
  }
  const name = id === recipient?.UserId ? recipient.UserName?.trim() || '你' : id;

  return '@' + name.replace(/\s+/g, ' ').replace(/[<>[\]\\*_~`]/g, char => String.fromCharCode(char.charCodeAt(0) + 0xfee0));
};

export const c2cText = (text: string, recipient: Recipient) => {
  return text.replace(/<qqbot-at-everyone\s*\/?>/gi, '').replace(/<qqbot-at-user\s+id\s*=\s*["']([^"']+)["']\s*\/?>/gi, (_, id) => c2cMention(id, recipient));
};

/** 在原生 Markdown、纯文本和媒体附文分流前转换，保留可复用的原始 Format。 */
export const prepareC2C = (items: DataEnums[], recipient: Recipient): DataEnums[] => {
  const render = (id?: string) => c2cMention(id, recipient);
  const raw = (text: string) => c2cText(text, recipient);
  const markdown = (nodes: DataMarkDown['value']): DataMarkDown['value'] => {
    return nodes.map(node => {
      if (node.type === 'MD.mention') {
        return { type: 'MD.content', value: node.options?.belong === 'channel' ? '' : render(node.value) };
      }
      if (node.type === 'MD.blockquote') {
        return { ...node, value: typeof node.value === 'string' ? raw(node.value) : markdown(node.value) };
      }
      if (node.type === 'MD.content' || node.type === 'MD.text') {
        return { ...node, value: raw(node.value) };
      }

      return node;
    });
  };

  return items.map(item => {
    if (item.type === 'Mention') {
      return { type: 'Text', value: item.options?.belong === 'user' ? render(item.value) : '' };
    }
    if (item.type === 'Markdown') {
      return { ...item, value: markdown(item.value) };
    }
    if (item.type === 'MarkdownOriginal' || item.type === 'Text') {
      return { ...item, value: raw(item.value) };
    }

    return item;
  });
};

/** 群聊、私聊和频道共用有序正文；提及等原生文本由发送上下文提供。 */
export const formatQQContent = (
  items: DataEnums[],
  renderNative: (item: DataEnums) => string,
  plain = false,
  hideUnsupported?: boolean | number,
  context: QQMarkdownContext = 'group'
): string => {
  return items
    .map(item => {
      if (item.type === 'Markdown') {
        return plain ? markdownToText(item.value, hideUnsupported) : createMarkdownText(item.value, context);
      }
      if (item.type === 'MarkdownOriginal') {
        const text = plain ? markdownRawToText(item.value, hideUnsupported) : item.value;

        return text ? `\n\n${text}\n\n` : '';
      }
      if (item.type === 'BT.group' || item.type === 'ButtonGroup') {
        if (!plain || Number(hideUnsupported) >= 4) {
          return '';
        }
        const text = item.value
          .map(row =>
            row.value
              .map(button => {
                if (Number(hideUnsupported) >= 3) {
                  return '';
                }
                if (Number(hideUnsupported) >= 2) {
                  return button.options?.data || button.value;
                }

                return hideUnsupported ? button.value : `[${button.value}]`;
              })
              .filter(Boolean)
              .join(' ')
          )
          .filter(Boolean)
          .join('\n');

        return text ? `\n\n${text}\n\n` : '';
      }

      return renderNative(item);
    })
    .join('');
};

/**
 * 将结构化 Markdown 子元素数组转为可读纯文本
 */
export const markdownToText = (items: DataMarkDown['value'], hideUnsupported?: boolean | number): string => {
  if (Number(hideUnsupported) >= 4) {
    return '';
  }

  return joinMarkdownParts(
    items,
    items.map(item => {
      switch (item.type) {
        case 'MD.text':
          return item.value;
        case 'MD.title':
          return hideUnsupported ? `${item.value}\n` : `【${item.value}】\n`;
        case 'MD.subtitle':
          return hideUnsupported ? `${item.value}\n` : `〖${item.value}〗\n`;
        case 'MD.bold':
        case 'MD.italic':
        case 'MD.italicStar':
        case 'MD.strikethrough':
          return item.value;
        case 'MD.link': {
          const v = item.value as unknown as { text: string; url?: string };

          if (Number(hideUnsupported) >= 3) {
            return '';
          }

          if (!v.url) {
            return v.text;
          }

          return Number(hideUnsupported) >= 2 ? v.url : `${v.text}( ${v.url} )`;
        }
        case 'MD.image':
          return hideUnsupported ? '' : '[图片]';
        case 'MD.list':
          return (
            item.value
              .map(li => {
                if (typeof li.value === 'object') {
                  return `${li.value.index}. ${li.value.text ?? ''}`;
                }

                return `· ${li.value}`;
              })
              .join('\n') + '\n'
          );
        case 'MD.blockquote':
          return renderMarkdownBlockquote(item.value, children => markdownToText(children, hideUnsupported));
        case 'MD.divider':
          return hideUnsupported ? '' : '————————\n';
        case 'MD.newline':
          return '\n';
        case 'MD.code':
          return item.value;
        case 'MD.mention':
          if (item.value === 'everyone') {
            return '@全体成员';
          }

          return `@${item.value ?? ''}`;
        case 'MD.content':
          return item.value;
        case 'MD.button':
          if (Number(hideUnsupported) >= 3) {
            return '';
          }
          if (Number(hideUnsupported) >= 2) {
            return (item as any).options?.data || String(item.value);
          }

          return hideUnsupported ? String(item.value) : `[${item.value}]`;
        default:
          return String((item as any)?.value ?? '');
      }
    })
  );
};

/**
 * 将按钮组转为可读纯文本
 */
export const buttonsToText = (rows: any[]): string => {
  return rows.map((row: any) => row.value.map((btn: any) => `[${btn.value}]`).join(' ')).join('\n');
};

/**
 * 将原始 Markdown 字符串转为可读纯文本
 * QQ Bot 不支持原始 Markdown 直接渲染，需要降级
 */
export const markdownRawToText = (raw: string, hideUnsupported?: boolean | number): string => {
  if (Number(hideUnsupported) >= 4) {
    return '';
  }

  let text = raw;

  // 图片 ![alt](url) → [图片] 或隐藏
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, hideUnsupported ? '' : '[图片]');
  // 链接 [text](url) → text 或 url（二级）
  text = text.replace(/\[([^\]]*)\]\(([^)]*)\)/g, Number(hideUnsupported) >= 2 ? '$2' : '$1');
  // 标题
  text = text.replace(/^#{1,6}\s+/gm, '');
  // 粗斜体
  text = text.replace(/(\*{3}|_{3})([^*_]+)\1/g, '$2');
  // 粗体
  text = text.replace(/(\*{2}|_{2})([^*_]+)\1/g, '$2');
  // 斜体
  text = text.replace(/(?<!\*)\*(?!\*)([^*]+)(?<!\*)\*(?!\*)/g, '$1');
  text = text.replace(/(?<!_)_(?!_)([^_]+)(?<!_)_(?!_)/g, '$1');
  // 删除线
  text = text.replace(/~~([^~]+)~~/g, '$1');
  // 行内代码
  text = text.replace(/`([^`]+)`/g, '$1');
  // 代码块
  text = text.replace(/```[\s\S]*?```/g, match => {
    return match.replace(/```\w*\n?/g, '').trim();
  });
  // 引用
  text = text.replace(/^>\s+/gm, '');
  // 分割线
  text = text.replace(/^[-*_]{3,}\s*$/gm, hideUnsupported ? '' : '————————');
  // 无序列表
  text = text.replace(/^[\s]*[-*+]\s+/gm, '· ');
  // 有序列表
  text = text.replace(/^[\s]*(\d+)\.\s+/gm, '$1. ');

  return text;
};

/**
 * 将 DataEnums 数组中不被原生处理的类型降级为文本
 *
 * qq-bot 原生支持: Text, Mention, Link, Image, ImageFile, ImageURL,
 *                  Markdown, BT.group
 * qq-bot 内部扩展: ButtonTemplate, Ark.list, Ark.Card, Ark.BigCard
 * 其余类型降级为文本
 */
export const dataEnumToText = (item: DataEnums, hideUnsupported?: boolean | number): string => {
  if (Number(hideUnsupported) >= 4) {
    return '';
  }

  switch (item.type) {
    case 'Select':
      return [item.options?.placeholder, ...item.value.map(option => [option.label, option.description].filter(Boolean).join(' · '))]
        .filter(Boolean)
        .join('\n');
    case 'Embed': {
      const card = item.value;
      return [
        card.author?.name,
        card.title,
        card.description,
        ...(card.fields ?? []).map(field => field.name + ' ' + field.value),
        card.url,
        card.image,
        card.thumbnail,
        card.footer?.text
      ]
        .filter(Boolean)
        .join('\n');
    }
    case 'MarkdownOriginal':
      return markdownRawToText(String(item.value), hideUnsupported);

    case 'Attachment':
      return hideUnsupported ? '' : `[附件${(item as any).options?.filename ? ': ' + (item as any).options.filename : ''}]`;

    case 'Audio':
      return hideUnsupported ? '' : '[音频]';

    case 'Video':
      return hideUnsupported ? '' : '[视频]';

    default:
      return '';
  }
};

const escapeAttribute = (value: string): string => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const mdFormatters: Record<string, (value: any, options?: any, context?: QQMarkdownContext) => string> = {
  'MD.title': value => `# ${value} `,
  'MD.subtitle': value => `## ${value} `,
  'MD.text': value => `${value} `,
  'MD.bold': value => `**${value}** `,
  'MD.divider': () => '\n***\n',
  'MD.italic': value => `__${value}__ `,
  'MD.italicStar': value => `*${value}* `,
  'MD.strikethrough': value => `~~${value}~~ `,
  'MD.blockquote': (value, _options, context) => renderMarkdownBlockquote(value, children => createMarkdownText(children, context)),
  'MD.newline': () => '\n',
  'MD.link': value => {
    if (!value?.text && !value?.url) {
      return '';
    }
    if (!value?.text || !value?.url) {
      return `<${value?.url ?? value?.text}> `;
    }

    return `[🔗${value?.text}](${value?.url}) `;
  },
  'MD.image': (value, options) => `\n![text #${options?.width || 208}px #${options?.height || 320}px](${value})\n`,
  'MD.mention': (value, options, context) => {
    const { belong } = options || {};

    if (belong === 'channel') {
      return '';
    }
    if (context === 'c2c') {
      return c2cMention(value);
    }
    if (value === 'everyone') {
      return '<qqbot-at-everyone />';
    }

    return `<qqbot-at-user id="${value}" />`;
  },
  'MD.content': value => `${value}`,
  'MD.button': (title, options, context) => {
    const { data, autoEnter } = options || {};
    const text = String(data ?? title ?? '');

    // enter 仅支持 C2C，且只允许 text；其他场景保留为输入指令。
    if (autoEnter && context === 'c2c') {
      return `<qqbot-cmd-enter text="${escapeAttribute(text)}" />`;
    }

    // 预留平台长度余量；先截断再编码，避免截断百分号转义序列或 emoji 的代理对。
    const inputText = text.slice(0, 80).replace(/[\uD800-\uDBFF]$/u, '');

    if (!inputText) {
      return '';
    }

    return `<qqbot-cmd-input text="${encodeURIComponent(inputText)}" show="${encodeURIComponent(String(title ?? ''))}" />`;
  }
};

export const createMarkdownText = (data: DataMarkDown['value'], context: QQMarkdownContext = 'group'): string => {
  return joinMarkdownParts(
    data,
    data.map(mdItem => {
      if (mdFormatters[mdItem.type]) {
        return mdFormatters[mdItem.type]((mdItem as any)?.value, (mdItem as any)?.options, context);
      }
      if (mdItem.type === 'MD.list' && typeof mdItem.value !== 'string') {
        const listStr = mdItem.value.map(listItem => {
          return typeof listItem.value === 'object' ? `\n${listItem.value.index}. ${listItem.value.text}` : `\n- ${listItem.value}`;
        });

        return `${listStr.join('')}\n`;
      }
      if (mdItem.type === 'MD.code') {
        const language = mdItem?.options?.language || '';

        return `\n\`\`\`${language}\n${mdItem.value}\n\`\`\`\n`;
      }

      return String(mdItem['value'] || '');
    })
  );
};

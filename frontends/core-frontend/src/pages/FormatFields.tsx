import { mdSummary, mdProblem, MdView } from './Markdown';
import { buttonRows, markdownParts } from '../../../../packages/alemonjs/src/application/runtime/console/bubbles';
import type { ReplyBlock } from '@/api/console';
import { Input } from '@/components/ui/input';
import { Field, FieldGroup } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';
import { Badge } from '@/components/ui/badge';
import { VariableText, type VariableProps, interpolate, type Samples } from './CanvasPreview';

type Extra = Exclude<ReplyBlock, { type: 'image' | 'canvas' }>;
export const names = {
  text: '文字',
  mention: '@ 提及',
  image: '图片',
  canvas: '设计图',
  markdown: 'Markdown',
  link: '链接',
  buttons: '按钮组',
  select: '下拉选择',
  embed: 'Embed 卡片',
  audio: '音频',
  video: '视频',
  attachment: '附件'
};
export function newElement(type: Exclude<Extra['type'], 'text'>): ReplyBlock {
  switch (type) {
    case 'buttons':
      return { type, items: [] };
    case 'select':
      return { type, customId: '', placeholder: '请选择', items: [] };
    case 'embed':
      return { type, title: '', text: '' };
    case 'mention':
      return { type, userId: '' };
    case 'markdown':
      return { type, items: [] };
    case 'link':
      return { type, text: '', url: '' };
    default:
      return { type, url: '' };
  }
}
const styles = { none: '普通', bold: '加粗', italic: '斜体', boldItalic: '粗斜体', block: '代码', strikethrough: '删除线' };
function validUrl(raw: string) {
  try {
    const u = new URL(raw);
    return /^https?:$/.test(u.protocol) && !u.username && !u.password;
  } catch {
    return false;
  }
}
export function problem(b: ReplyBlock): string {
  switch (b.type) {
    case 'markdown':
      return mdProblem(b, problem);
    case 'text':
      return b.text.trim() ? '' : '请输入内容';
    case 'image':
      return /^[a-f0-9]{64}\.(png|gif|jpg|webp)$/.test(b.image) || validUrl(b.image) ? '' : '请选择素材或输入图片地址';
    case 'mention':
      return b.userId === undefined || (/^[^\s<>]{1,128}$/.test(b.userId) && !/^@?(everyone|all|here)$/i.test(b.userId)) ? '' : '请输入单个用户 ID';
    case 'link':
    case 'attachment':
    case 'video':
    case 'audio':
      return b.type === 'link' && !b.text.trim() ? '请输入链接文字' : validUrl(b.url) ? '' : '请输入 HTTP(S) 地址';
    case 'embed':
      return b.title.trim() && b.text.trim() ? '' : '请填写卡片标题和正文';
    case 'buttons':
      if (buttonRows(b).some(row => !row.items.length)) return '请为每一行拖入按钮，或移除空行';
      return b.items.every(x => x.label.trim() && (x.kind === 'link' ? validUrl(x.value) : x.value.trim() && x.value.length <= 256))
        ? ''
        : '请填写按钮文字与指令或网址';
    case 'select':
      if (!b.items.length) return '请放入选项';
      return !b.customId.trim() || !b.placeholder.trim() || b.items.some(x => !x.label.trim() || !x.value.trim())
        ? '请补全选择器和选项'
        : new Set(b.items.map(x => x.value)).size !== b.items.length
        ? '选项值不能重复'
        : '';
    case 'canvas':
      return '';
  }
}
export function summary(b: ReplyBlock) {
  if (b.type === 'mention') return '@' + (b.userId ?? '发送者');
  if (b.type === 'markdown') return markdownParts(b).map(mdSummary).join('');
  if (b.type === 'text') return b.text;
  if (b.type === 'canvas') return '设计图 · ' + b.canvas.width + ' × ' + b.canvas.height;
  return (
    '[' +
    names[b.type] +
    '] ' +
    (b.type === 'buttons'
      ? b.items.map(x => x.label).join(' / ')
      : b.type === 'select'
      ? b.placeholder
      : b.type === 'link'
      ? b.text
      : b.type === 'embed'
      ? b.title
      : '')
  );
}
function line(label: string, value: string, update: (s: string) => void, maxLength = 100, placeholder = '') {
  return (
    <Field label={label} required>
      {control => <Input {...control} maxLength={maxLength} value={value} placeholder={placeholder} onInput={e => update(e.currentTarget.value)} />}
    </Field>
  );
}
export function FormatFields({
  block: b,
  change,
  childIndex,
  ...variables
}: VariableProps & { childIndex?: number; block: Extra; change: (v: ReplyBlock) => void }) {
  switch (b.type) {
    case 'mention':
      return b.userId === undefined ? (
        <Badge variant='secondary'>发送时提及触发该消息的用户</Badge>
      ) : (
        line('用户 ID', b.userId, userId => change({ ...b, userId }), 128)
      );
    case 'markdown':
      return null;
    case 'text':
      return (
        <>
          {b.type === 'text' && (
            <NativeSelect
              aria-label='文字样式'
              value={b.style ?? 'none'}
              onChange={e => {
                const style = e.currentTarget.value;
                change({ ...b, style: style === 'none' ? undefined : (style as typeof b.style) });
              }}
            >
              {Object.entries(styles).map(([v, label]) => (
                <option value={v}>{label}</option>
              ))}
            </NativeSelect>
          )}
          <VariableText {...variables} label='回复文字' text={b.text} update={text => change({ ...b, text })} />
        </>
      );
    case 'link':
    case 'audio':
    case 'video':
    case 'attachment':
      return (
        <FieldGroup>
          {b.type === 'link' && line('链接文字', b.text, text => change({ ...b, text }), 256)}
          {line(names[b.type] + '地址', b.url, url => change({ ...b, url }), 2048, 'https://…')}
        </FieldGroup>
      );
    case 'embed':
      return (
        <FieldGroup>
          {line('卡片标题', b.title, title => change({ ...b, title }), 128)}
          <VariableText {...variables} label='卡片正文' text={b.text} update={text => change({ ...b, text })} />
        </FieldGroup>
      );
    case 'buttons':
    case 'select': {
      if (childIndex === undefined)
        return b.type === 'buttons' ? null : (
          <FieldGroup>
            {line('交互标识', b.customId, customId => change({ ...b, customId }))}
            {line('提示文字', b.placeholder, placeholder => change({ ...b, placeholder }))}
          </FieldGroup>
        );
      if (b.type === 'buttons') {
        const item = b.items[childIndex];
        const patch = (v: Partial<typeof item>) => change({ ...b, items: b.items.map((x, i) => (i === childIndex ? { ...x, ...v } : x)) });
        return (
          <FieldGroup>
            {line('按钮文字', item.label, label => patch({ label }), 80)}
            <NativeSelect aria-label='按钮类型' value={item.kind} onChange={e => patch({ kind: e.currentTarget.value === 'link' ? 'link' : 'command' })}>
              <option value='command'>发送指令</option>
              <option value='link'>打开链接</option>
            </NativeSelect>
            {line(item.kind === 'link' ? '打开网址' : '执行指令', item.value, value => patch({ value }), item.kind === 'link' ? 2048 : 256)}
          </FieldGroup>
        );
      }
      const item = b.items[childIndex];
      const patch = (v: Partial<typeof item>) => change({ ...b, items: b.items.map((x, i) => (i === childIndex ? { ...x, ...v } : x)) });
      return (
        <FieldGroup>
          {line('选项文字', item.label, label => patch({ label }), 80)}
          {line('选项值', item.value, value => patch({ value }))}
        </FieldGroup>
      );
    }
  }
}
export function FormatPreview({ block: b, values, literal, plain }: { block: Extra; values: Samples; plain?: boolean; literal?: string }) {
  const expand = (s: string) => interpolate(s, values);
  switch (b.type) {
    case 'text':
      return <span className={'format-' + (b.style || 'none')}>{literal ?? expand(b.text)}</span>;
    case 'mention':
      return <span className='format-mention'>@{b.userId ?? values['user.name'] ?? '发送者'}</span>;
    case 'link':
      return (
        <span className='text-primary underline' title={b.url}>
          {expand(b.text) || b.url}
        </span>
      );
    case 'markdown':
      return (
        <div className='format-markdown whitespace-pre-wrap'>
          {markdownParts(b).map((part, i) => (
            <MdView plain={plain} part={part} values={values} key={i} />
          ))}
        </div>
      );
    case 'buttons':
      if (plain)
        return (
          <span className='whitespace-pre-wrap'>
            {buttonRows(b)
              .map(row => row.items.map(x => '[' + x.label + ']').join(' '))
              .join('\n')}
          </span>
        );
      return (
        <>
          {buttonRows(b).map(({ items, start }) => (
            <div key={start} className='format-buttons'>
              {items.map(x => (
                <Badge variant='outline' title={x.value}>
                  {x.label || '按钮'}
                  {x.kind === 'link' ? ' ↗' : ''}
                </Badge>
              ))}
            </div>
          ))}
        </>
      );
    case 'select':
      if (plain) return <span className='whitespace-pre-wrap'>{[b.placeholder, ...b.items.map(x => x.label)].filter(Boolean).join('\n')}</span>;
      return (
        <NativeSelect aria-label='下拉预览' value=''>
          <option value='' disabled>
            {b.placeholder}
          </option>
          {b.items.map(x => (
            <option value={x.value}>{x.label}</option>
          ))}
        </NativeSelect>
      );
    case 'embed':
      if (plain) return <span className='whitespace-pre-wrap'>{[expand(b.title), expand(b.text)].filter(Boolean).join('\n')}</span>;
      return (
        <div className='format-embed'>
          <b>{expand(b.title)}</b>
          <div>{expand(b.text)}</div>
        </div>
      );
    default:
      return (
        <div>
          <Badge variant='secondary'>{names[b.type]}</Badge> {b.url}
        </div>
      );
  }
}

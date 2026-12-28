import { useEffect, useState } from 'preact/hooks';
import { SearchInput } from '@/components/ui/input-group';
import type { MarkdownPart, ReplyBlock } from '@/api/console';
import { ImagePreview } from './ImageFields';
import {
  imageBlock,
  markdownImageSize,
  validImageSize,
  markdownParts,
  markdownLimit,
  validMentionId,
  type MarkdownBlock
} from '../../../../packages/alemonjs/src/application/runtime/console/bubbles';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Field, FieldGroup } from '@/components/ui/field';
import { VariableText, interpolate, type VariableProps, type Samples } from './CanvasPreview';
import {
  Type,
  AtSign,
  User,
  Users,
  Heading1,
  Heading2,
  Bold,
  Italic,
  Strikethrough,
  Quote,
  Image,
  Link2,
  List,
  Code,
  CornerDownLeft,
  Minus,
  MousePointerClick,
  FileText
} from 'lucide-preact';

type Kind = MarkdownPart['kind'];
export const mdTools = {
  text: ['文字', Type],
  sender: ['@发送者', AtSign],
  mention: ['@指定用户', User],
  everyone: ['@所有人', Users],
  title: ['标题', Heading1],
  subtitle: ['副标题', Heading2],
  bold: ['加粗', Bold],
  italic: ['斜体', Italic],
  strike: ['删除线', Strikethrough],
  quote: ['引用', Quote],
  image: ['图片', Image],
  link: ['链接', Link2],
  list: ['列表', List],
  code: ['代码', Code],
  newline: ['换行', CornerDownLeft],
  divider: ['分割线', Minus],
  button: ['指令按钮', MousePointerClick],
  raw: ['原文', FileText]
} as const satisfies Record<Kind, unknown>;
export function mdPart(kind: Kind): MarkdownPart {
  switch (kind) {
    case 'mention':
      return { kind, userId: '' };
    case 'link':
      return { kind, text: '', url: '' };
    case 'button':
      return { kind, text: '', command: '' };
    case 'image':
      return { kind, url: '' };
    case 'sender':
    case 'everyone':
    case 'newline':
    case 'divider':
      return { kind };
    default:
      return { kind, text: '' };
  }
}
export function mdProblem(b: MarkdownBlock, problem: (block: ReplyBlock) => string) {
  const parts = markdownParts(b);
  if (!parts.length) return '请添加 Markdown 子积木';
  if (parts.length > markdownLimit) return '最多 32 个子积木';
  let total = 0;
  for (const p of parts) {
    if ('text' in p) {
      if (!p.text.trim()) return '请填写' + mdTools[p.kind][0] + '内容';
      total += p.text.length;
    }
    if (p.kind === 'image' && !validImageSize(p)) return '显示宽高须为正整数';
    if (p.kind === 'image' || p.kind === 'link') {
      const issue = problem(p.kind === 'image' ? imageBlock(p) : { type: 'link', text: p.text, url: p.url });
      if (issue) return issue;
    }
    if (p.kind === 'mention' && !validMentionId(p.userId)) return '请输入单个用户 ID';
    if (p.kind === 'button' && !p.command.trim()) return '请填写执行指令';
  }
  return total > 4000 ? 'Markdown 文字超过 4000 字' : '';
}
export function mdSummary(p: MarkdownPart) {
  if ('text' in p) return p.text;
  if (p.kind === 'mention') return '@' + p.userId;
  if (p.kind === 'newline') return '\n';
  return mdTools[p.kind][0];
}
export function MdView({ part: p, values, chip = false, plain }: { plain?: boolean; part: MarkdownPart; values: Samples; chip?: boolean }) {
  const text = 'text' in p ? interpolate(p.text, values) : '';
  if (plain && 'text' in p) {
    if (p.kind === 'title')
      return (
        <>
          【{text}】<br />
        </>
      );
    if (p.kind === 'subtitle')
      return (
        <>
          〖{text}〗<br />
        </>
      );
    if (p.kind === 'link')
      return (
        <>
          {text}( {p.url} )
        </>
      );
    if (p.kind === 'list')
      return (
        <>
          {text
            .split('\n')
            .map(line => '· ' + line)
            .join('\n')}
          <br />
        </>
      );
    return <>{text}</>;
  }
  if (chip && !text && 'text' in p) return <>{mdTools[p.kind][0]}</>;
  switch (p.kind) {
    case 'sender':
    case 'mention':
    case 'everyone':
      return (
        <span className='format-mention'>
          @{p.kind === 'mention' ? p.userId || '指定用户' : p.kind === 'sender' ? values['user.name'] || '发送者' : '所有人'}
        </span>
      );
    case 'title':
      return <strong className='block text-lg'>{text}</strong>;
    case 'subtitle':
      return <strong className='block'>{text}</strong>;
    case 'bold':
      return <b>{text}</b>;
    case 'italic':
      return <i>{text}</i>;
    case 'strike':
      return <s>{text}</s>;
    case 'quote':
      return <span className='block border-l-2 pl-2'>{text}</span>;
    case 'code':
      return <code>{text}</code>;
    case 'list':
      return (
        <span className='block'>
          {text.split('\n').map((v, i) => (
            <span key={i} className='block'>
              • {v}
            </span>
          ))}
        </span>
      );
    case 'newline':
      return chip ? <>↵ 换行</> : <br />;
    case 'divider':
      return chip ? <>─ 分割线</> : <hr />;
    case 'link':
      return (
        <span className='underline' title={p.url}>
          {text}
        </span>
      );
    case 'image': {
      const preview = <ImagePreview image={imageBlock(p)} values={values} thumbnail={chip} />;
      if (chip || !validImageSize(p)) return preview;
      const { width, height } = markdownImageSize(p);
      return (
        <div
          className='md-picture'
          title={width + ' × ' + height + ' px'}
          style={{ width: Math.min(width, (480 * width) / height), aspectRatio: width + '/' + height }}
        >
          {preview}
        </div>
      );
    }
    case 'button':
      return chip ? <>{text}</> : <Badge variant='outline'>{text}</Badge>;
    case 'raw':
      return (
        <>
          {text.split('\n').map((s, i) => (
            <span key={i}>
              {i > 0 && <br />}
              {/^#{1,6} /.test(s) ? (
                <b>{s.replace(/^#+ /, '')}</b>
              ) : (
                s
                  .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
                  .map(t => (t.startsWith('**') ? <b>{t.slice(2, -2)}</b> : t.startsWith('`') && t.endsWith('`') ? <code>{t.slice(1, -1)}</code> : t))
              )}
            </span>
          ))}
        </>
      );
    default:
      return <>{text}</>;
  }
}

type Member = { id: string; name: string; note: string };
export type MemberSource = () => Promise<Member[]>;
function Members({ load, choose }: { load: MemberSource; choose: (id: string) => void }) {
  const [list, set] = useState<Member[]>();
  const [query, search] = useState('');
  const [failed, fail] = useState(false);
  useEffect(() => {
    let live = true;
    load()
      .then(items => {
        if (live) set(items);
      })
      .catch(() => {
        if (live) fail(true);
      });
    return () => {
      live = false;
    };
  }, [load]);
  if (failed) return <small>成员列表不可用，请填写用户 ID。</small>;
  if (!list) return <small>正在读取群成员…</small>;
  const matches = list.filter(m => validMentionId(m.id) && [m.id, m.name, m.note].join(' ').toLowerCase().includes(query.trim().toLowerCase())).slice(0, 8);
  return (
    <div className='grid gap-1 min-w-0'>
      <SearchInput placeholder='搜索群成员或 ID' value={query} onValueChange={search} />
      {matches.map(m => (
        <Button key={m.id} variant='ghost' className='min-w-0 justify-between' onClick={() => choose(m.id)}>
          <span className='truncate'>{m.name}</span>
          <small className='truncate'>{m.id}</small>
        </Button>
      ))}
      {!matches.length && <small>没有匹配的成员</small>}
    </div>
  );
}
export function MdFields({
  block,
  index,
  change,
  select,
  privateChat,
  members,
  timer,
  ...props
}: VariableProps & {
  block: MarkdownBlock;
  index?: number;
  change: (next: MarkdownBlock) => void;
  select: (i: number) => void;
  privateChat: boolean;
  members?: MemberSource;
  timer: boolean;
}) {
  const items = markdownParts(block);
  if (index === undefined || !items[index]) return <small>从积木栏添加内容，点击子积木编辑，拖动调整顺序。</small>;
  const p = items[index];
  function patch(next: MarkdownPart) {
    if (block.items === undefined && next.kind === 'raw') change({ type: 'markdown', text: next.text });
    else change({ type: 'markdown', items: items.map((v, j) => (index === j ? next : v)) });
  }
  function field(label: string, value: string, set: (v: string) => void, max = 128) {
    return (
      <Field label={label} required>
        {control => <Input {...control} value={value} maxLength={max} onInput={e => set(e.currentTarget.value)} />}
      </Field>
    );
  }
  if (p.kind === 'mention')
    return (
      <FieldGroup>
        {field('用户 ID', p.userId, userId => patch({ ...p, userId }), 128)}
        {members && <Members load={members} choose={userId => patch({ ...p, userId })} />}
      </FieldGroup>
    );
  if (p.kind === 'everyone') return <small className='warn'>发送时将提及所有人，需平台支持和相应权限。</small>;
  if (p.kind === 'sender') return <small>发送时提及当前发送者。</small>;
  const mentions = (start: number, end: number) => {
    if (!('text' in p)) return null;
    const before = p.text.slice(0, start),
      after = p.text.slice(end);
    const left = before.trim() ? [{ ...p, text: before }] : [],
      right = after.trim() ? [{ ...p, text: after }] : [];
    return (['sender', 'mention', 'everyone'] as const)
      .filter(k => !timer || k === 'mention')
      .map(k => (
        <Button
          key={k}
          size='sm'
          disabled={items.length + left.length + right.length > markdownLimit}
          onClick={() => {
            const next = items.slice();
            next.splice(index, 1, ...left, mdPart(k), ...right);
            change({ type: 'markdown', items: next });
            select(index + left.length);
          }}
        >
          {mdTools[k][0]}
        </Button>
      ));
  };
  return (
    <FieldGroup>
      {p.kind === 'link' && field('链接地址', p.url, url => patch({ ...p, url }), 2048)}
      {p.kind === 'button' || p.kind === 'link'
        ? field(p.kind === 'button' ? '按钮文字' : '链接文字', p.text, text => patch({ ...p, text }), p.kind === 'button' ? 80 : 256)
        : 'text' in p && (
            <VariableText
              {...props}
              label={p.kind === 'raw' ? 'Markdown 源文' : p.kind === 'list' ? '列表 · 每行一项' : mdTools[p.kind][0] + '内容'}
              text={p.text}
              update={text => patch({ ...p, text })}
              mentions={!privateChat && (p.kind === 'text' || p.kind === 'raw') ? mentions : undefined}
            />
          )}
      {p.kind === 'button' && field('执行指令', p.command, command => patch({ ...p, command }), 256)}
    </FieldGroup>
  );
}

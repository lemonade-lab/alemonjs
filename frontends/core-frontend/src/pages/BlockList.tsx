import { useState } from 'preact/hooks';
import { CanvasPreview, VariableText, SampleFields, interpolate, type Samples } from './CanvasPreview';
import { Gallery, Picture, Upload } from './shared';
import { template } from './Designer';
import type { ReplyBlock, ReplyCanvas } from '@/api/console';

export function BlockList({
  blocks,
  setBlocks,
  design,
  values,
  help = false,
  workflow = false,
  timer = false
}: {
  blocks: ReplyBlock[];
  setBlocks: (b: ReplyBlock[]) => void;
  design: (i: number, c: ReplyCanvas) => void;
  values?: Samples;
  help?: boolean;
  workflow?: boolean;
  timer?: boolean;
}) {
  const [dragging, drag] = useState<number>();
  const replace = (i: number, b: ReplyBlock) => setBlocks(blocks.map((v, j) => (i === j ? b : v)));
  const blank = blocks.length === 1 && blocks[0].type === 'text' && !blocks[0].text;
  const append = (block: ReplyBlock) => setBlocks(blank ? [block] : [...blocks, block]);
  const move = (index: number, dest: number) => {
    const next = blocks.slice();
    next.splice(dest, 0, ...next.splice(index, 1));
    setBlocks(next);
  };
  return (
    <>
      {blocks.map((block, i) => (
        <section
          className='block'
          key={i}
          onDragOver={e => {
            if (dragging !== undefined) e.preventDefault();
          }}
          onDrop={e => {
            if (dragging !== undefined) {
              e.preventDefault();
              move(dragging, i);
              drag(undefined);
            }
          }}
        >
          <div className='row'>
            <b
              draggable
              title='拖动调整顺序'
              onDragStart={e => {
                if (!e.dataTransfer) return;
                drag(i);
                e.dataTransfer.setData('text/plain', String(i));
                e.dataTransfer.effectAllowed = 'move';
              }}
              onDragEnd={() => drag(undefined)}
            >
              ⠿　{i + 1} · {{ text: '文字', image: '图片', mention: '@ 发送者', canvas: '设计图' }[block.type]}
            </b>
            <div className='actions'>
              <button title='上移消息' disabled={!i} onClick={() => move(i, i - 1)}>
                ↑
              </button>
              <button title='下移消息' disabled={i === blocks.length - 1} onClick={() => move(i, i + 1)}>
                ↓
              </button>
              <button disabled={blocks.length >= 16} onClick={() => setBlocks([...blocks.slice(0, i + 1), block, ...blocks.slice(i + 1)])}>
                复制
              </button>
              <button className='danger' onClick={() => setBlocks(blocks.filter((_, j) => j !== i))}>
                移除
              </button>
            </div>
          </div>
          {block.type === 'text' && <VariableText label='回复文字' text={block.text} update={text => replace(i, { type: 'text', text })} />}
          {block.type === 'image' && (
            <>
              <label>
                在线图片地址
                <input
                  value={/^https?:/i.test(block.image) ? block.image : ''}
                  placeholder='https://…'
                  onInput={e => replace(i, { type: 'image', image: e.currentTarget.value.trim() })}
                />
              </label>
              <Upload choose={image => replace(i, { type: 'image', image })} />
              <Gallery selected={block.image} choose={image => replace(i, { type: 'image', image })} />
            </>
          )}
          {block.type === 'canvas' && (
            <button className='designCall' aria-label='编辑设计图' onClick={() => design(i, block.canvas)}>
              编辑设计图 · {block.canvas.width} × {block.canvas.height} ↗
            </button>
          )}
        </section>
      ))}
      <div className='actions insert'>
        <button disabled={blocks.length >= 16} onClick={() => setBlocks([...blocks, { type: 'text', text: '' }])}>
          ＋ 文字
        </button>
        {!timer && (
          <button disabled={blocks.length >= 16} onClick={() => append({ type: 'mention' })}>
            ＋ @发送者
          </button>
        )}
        <button disabled={blocks.length >= 16} onClick={() => append({ type: 'image', image: '' })}>
          ＋ 图片
        </button>
        <button
          disabled={blocks.length >= 16 || blocks.filter(b => b.type === 'canvas').length >= 3}
          onClick={() => design(blank ? 0 : blocks.length, template(help, workflow, values))}
        >
          ＋ 设计图
        </button>
      </div>
      {help && (
        <button disabled={blocks.length >= 16} onClick={() => setBlocks([...blocks, { type: 'text', text: '{{help.commands}}' }])}>
          ＋ 自动指令目录
        </button>
      )}
    </>
  );
}
export function MessagePreview({
  blocks,
  values,
  updateSamples,
  title,
  literal,
  hint,
  workflow = false
}: {
  blocks: ReplyBlock[];
  values: Samples;
  updateSamples: (s: Samples) => void;
  title: string;
  literal?: string;
  hint?: string;
  workflow?: boolean;
}) {
  return (
    <aside className='preview'>
      <small>消息预览</small>
      <div className='bubble mine'>{title}</div>
      <div className='bubble'>
        {blocks.map((block, i) => (
          <div key={i}>
            {block.type === 'text' && (literal ?? interpolate(block.text, values))}
            {block.type === 'mention' && <b>@{values['user.name']}</b>}
            {block.type === 'image' && <Picture id={block.image} />}
            {block.type === 'canvas' && (
              <div className='miniCanvas' style={{ aspectRatio: block.canvas.width + '/' + block.canvas.height }}>
                <CanvasPreview canvas={block.canvas} values={values} />
              </div>
            )}
          </div>
        ))}
      </div>
      <SampleFields values={values} update={updateSamples} />
      <p>
        {hint ??
          (workflow ? '编辑器使用示例值。应用后请模拟运行，确认实际分支和图文顺序。' : '实际目录按平台、会话与应用访问策略过滤。图片发送效果取决于平台。')}
      </p>
    </aside>
  );
}

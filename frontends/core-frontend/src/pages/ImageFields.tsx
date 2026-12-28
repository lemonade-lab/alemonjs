import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Gallery, Picture, Upload } from './shared';
import { CanvasPreview, type Samples } from './CanvasPreview';
import { useRef } from 'preact/hooks';
import type { ReplyBlock } from '@/api/console';
import {
  imageBlock,
  markdownImage,
  markdownImageSize,
  type MarkdownImage,
  type ImageBlock
} from '../../../../packages/alemonjs/src/application/runtime/console/bubbles';

export type DisplaySize = Pick<MarkdownImage, 'width' | 'height'>;
type PictureNode = ImageBlock | MarkdownImage;
function pictureAt(block: ReplyBlock | undefined, child?: number): PictureNode | undefined {
  if (block?.type === 'image' || block?.type === 'canvas') return block;
  const part = block?.type === 'markdown' && child !== undefined ? block.items?.[child] : undefined;
  return part?.kind === 'image' ? part : undefined;
}
const asImage = (node: PictureNode) => ('kind' in node ? imageBlock(node) : node);

// Key by immutable node, never by position. Moves and undo retain the alternate
// source, while serialized rules contain only the active image.
export function useImageDrafts(blocks: ReplyBlock[], index: number, child?: number) {
  const drafts = useRef(new WeakMap<PictureNode, PictureNode>()).current;
  const selected = pictureAt(blocks[index], child);
  const other = selected && drafts.get(selected);
  function replaceImage(group: number, at: number | undefined, image: ImageBlock, size?: DisplaySize) {
    const parent = blocks[group];
    const old = pictureAt(parent, at);
    if (!old) return;
    const sameSource = asImage(old).type === image.type;
    const next = blocks.slice();
    if (parent.type === 'markdown' && parent.items && at !== undefined) {
      const items = parent.items.slice();
      const prior = sameSource ? old : drafts.get(old);
      const dimensions = size ?? (prior && 'kind' in prior ? prior : {});
      const part = markdownImage(image);
      if (dimensions.width !== undefined) part.width = dimensions.width;
      if (dimensions.height !== undefined) part.height = dimensions.height;
      items[at] = part;
      next[group] = { type: 'markdown', items };
    } else next[group] = { ...image };
    const node = pictureAt(next[group], at)!;
    const alternate = sameSource ? drafts.get(old) : old;
    if (alternate) drafts.set(node, alternate);
    return next;
  }
  return {
    selectedImage: selected && asImage(selected),
    alternate: other && asImage(other),
    markdown: selected && 'kind' in selected ? selected : undefined,
    replaceImage
  };
}

function ImageSizeFields({ part, change }: { part: MarkdownImage; change: (size: DisplaySize) => void }) {
  const size = markdownImageSize(part);
  const defaults = markdownImageSize({ ...part, width: undefined, height: undefined });
  return (
    <div className='grid gap-2'>
      <div className='row'>
        <b>显示尺寸 · px</b>
        <Button size='sm' variant='ghost' disabled={part.width === undefined && part.height === undefined} onClick={() => change({})}>
          恢复默认
        </Button>
      </div>
      <div className='grid grid-cols-2 gap-2'>
        {(['width', 'height'] as const).map(axis => (
          <label key={axis} className='min-w-0'>
            {axis === 'width' ? '显示宽度' : '显示高度'}
            <Input
              type='number'
              min={1}
              step={1}
              inputMode='numeric'
              value={size[axis] || ''}
              onInput={e => change({ width: part.width, height: part.height, [axis]: Number(e.currentTarget.value) })}
            />
          </label>
        ))}
      </div>
      <small>
        默认 {defaults.width} × {defaults.height} px · 仅用于支持尺寸的 Markdown
      </small>
    </div>
  );
}

export function ImageFields({
  image,
  alternate,
  markdown,
  change,
  design
}: {
  image: ImageBlock;
  alternate?: ImageBlock;
  markdown?: MarkdownImage;
  change: (value: ImageBlock, size?: DisplaySize) => void;
  design: () => void;
}) {
  const choose = (image: string) => change({ type: 'image', image });
  return (
    <>
      <ToggleGroup
        label='图片来源'
        items={[
          { value: 'url', label: '图片 URL' },
          { value: 'design', label: '自行设计' }
        ]}
        value={image.type === 'canvas' ? 'design' : 'url'}
        onValueChange={v => {
          if ((v === 'url') === (image.type === 'image')) return;
          if (alternate) change(alternate);
          else if (v === 'url') choose('');
          else design();
        }}
      />
      {markdown && <ImageSizeFields part={markdown} change={size => change(image, size)} />}
      {image.type === 'canvas' ? (
        <Button variant='secondary' className='designCall' aria-label='编辑设计图' onClick={design}>
          编辑设计图 · {image.canvas.width} × {image.canvas.height} ↗
        </Button>
      ) : (
        <>
          <label>
            在线图片地址
            <Input value={/^[a-f0-9]{64}\./.test(image.image) ? '' : image.image} placeholder='https://…' onInput={e => choose(e.currentTarget.value.trim())} />
          </label>
          <Upload choose={choose} />
          <Gallery selected={image.image} choose={choose} />
        </>
      )}
    </>
  );
}

export function ImagePreview({ image, values, thumbnail = false }: { image: ImageBlock; values: Samples; thumbnail?: boolean }) {
  if (image.type === 'image') return image.image ? <Picture id={image.image} thumbnail={thumbnail} /> : <>图片</>;
  return (
    <div className='miniCanvas' style={{ aspectRatio: image.canvas.width + '/' + image.canvas.height }}>
      <CanvasPreview canvas={image.canvas} values={values} />
    </div>
  );
}

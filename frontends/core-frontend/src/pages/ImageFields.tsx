import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Gallery, Picture, Upload } from './shared';
import { CanvasPreview, type Samples } from './CanvasPreview';
import { useRef } from 'preact/hooks';
import type { ReplyBlock } from '@/api/console';
import { imageBlock, markdownImage, type MarkdownImage, type ImageBlock } from '../../../../packages/alemonjs/src/application/runtime/console/bubbles';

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
  const drafts = useRef(new WeakMap<PictureNode, ImageBlock>()).current;
  const selected = pictureAt(blocks[index], child);
  function replaceImage(group: number, at: number | undefined, image: ImageBlock) {
    const parent = blocks[group];
    const old = pictureAt(parent, at);
    if (!old) return;
    const next = blocks.slice();
    if (parent.type === 'markdown' && parent.items && at !== undefined) {
      const items = parent.items.slice();
      items[at] = markdownImage(image);
      next[group] = { type: 'markdown', items };
    } else next[group] = { ...image };
    const node = pictureAt(next[group], at)!;
    const previous = asImage(old);
    const alternate = previous.type === image.type ? drafts.get(old) : previous;
    if (alternate) drafts.set(node, alternate);
    return next;
  }
  return { selectedImage: selected && asImage(selected), alternate: selected && drafts.get(selected), replaceImage };
}

export function ImageFields({
  image,
  alternate,
  change,
  design
}: {
  image: ImageBlock;
  alternate?: ImageBlock;
  change: (value: ImageBlock) => void;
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

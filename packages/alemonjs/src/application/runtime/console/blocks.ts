import { readFile } from 'node:fs/promises';
import type { ReplyBlock } from '../../../types/console-design.js';
import type { FlowPart } from '../../../types/workflow.js';
import { Format } from '../../format/message-format.js';
import { Media } from '../../media.js';
import { assetFile, assetPattern, check } from './storage.js';
import { substitute, type Values } from './variables.js';

// Render once in message order. Only a dry run retains the display payload.
export async function composeBlocks(
  blocks: ReplyBlock[],
  values: Values,
  options: {
    userId?: string;
    avatar?: () => Promise<Buffer | undefined>;
    direct?: boolean;
    preview?: { remaining: number };
    fallback?: () => void;
  }
) {
  const format = Format.create();
  const parts: FlowPart[] = [];
  const addText = (text: string) => {
    if (!text) {
      return;
    }
    if (options.preview) {
      parts.push({ type: 'text', value: text });
    } else {
      format.addText(text);
    }
  };

  for (const block of blocks) {
    switch (block.type) {
      case 'mention':
        if (options.userId) {
          if (options.preview) {
            parts.push({ type: 'mention', value: options.userId });
          } else {
            format.addMention(options.userId);
          }
        }
        break;
      case 'text':
        addText(substitute(block.text, values));
        break;
      case 'image': {
        const source = block.image;
        const asset = assetPattern.test(source);

        if (options.preview) {
          parts.push({ type: 'image', value: source });
        } else if (options.direct) {
          // Active messages bypass useMessage's structured media preparation.
          format.addImage(asset ? await readFile(assetFile(source)) : source);
        } else {
          format.addImage(Media.image(asset ? { filePath: assetFile(source) } : { url: source }));
        }
        break;
      }
      case 'canvas': {
        try {
          const { renderCanvas } = await import('./render.js');
          const { png, clipped, directoryClipped } = await renderCanvas(block.canvas, values, options.avatar);

          if (options.preview) {
            options.preview.remaining -= png.length;
            check(options.preview.remaining >= 0, '预览图片总计超过 12 MB，请缩小画布');
            parts.push({ type: 'canvas', value: png.toString('base64'), clipped });
          } else {
            format.addImage(png);
          }
          if (directoryClipped && values['help.commands']) {
            addText(values['help.commands']);
          }
        } catch (error) {
          if (!options.fallback) {
            throw error;
          }
          options.fallback();
          addText(block.canvas.layers.flatMap(l => (l.type === 'text' ? [substitute(l.text, values)] : [])).join('\n') || '图片暂时不可用');
        }
        break;
      }
    }
  }

  return { format, parts };
}

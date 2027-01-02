import { readFile } from 'node:fs/promises';
import type { ReplyCanvas, CanvasLayer } from '../../../types/console.js';
import type { SKRSContext2D } from '@napi-rs/canvas';
import { assetFile, check, ConsoleError } from './storage.js';
import { substitute, token, type Values } from './variables.js';

type TextLayer = Extract<CanvasLayer, { type: 'text' }>;
function drawText(ctx: SKRSContext2D, layer: TextLayer, text: string) {
  const { width, height, align, size } = layer;

  const fonts = {
    sans: '"Arial", "Noto Sans CJK SC", "Microsoft YaHei", "Hiragino Sans GB", sans-serif',
    serif: '"Georgia", "Noto Serif CJK SC", "Songti SC", "SimSun", serif',
    mono: '"Menlo", "Consolas", "DejaVu Sans Mono", "Hiragino Sans GB", monospace'
  };

  ctx.font = (layer.bold ? 'bold ' : '') + size + 'px ' + fonts[layer.font ?? 'sans'];
  ctx.textBaseline = 'middle';
  ctx.textAlign = align;
  ctx.fillStyle = layer.color;
  const x = align === 'center' ? width / 2 : align === 'right' ? width : 0;
  const lineHeight = Math.round(size * 1.35);
  const maxLines = Math.max(1, Math.floor((height - size) / lineHeight) + 1);
  const lines: string[] = [];

  // Measure just the visible prefix, including mixed CJK and Latin content.
  for (const paragraph of text.split('\n')) {
    let line = '';

    for (const char of paragraph) {
      if (line && (line.length >= 512 || ctx.measureText(line + char).width > width)) {
        lines.push(line);
        line = '';
        if (lines.length >= maxLines) {
          break;
        }
      }
      line += char;
    }
    lines.push(line);
    if (lines.length > maxLines) {
      break;
    }
  }
  const clipped = lines.length > maxLines || height < size || lines.some(line => ctx.measureText(line).width > width);

  for (let i = 0; i < Math.min(maxLines, lines.length); i++) {
    let line = lines[i];

    if (clipped && i === maxLines - 1) {
      const chars = Array.from(line);

      while (chars.length && ctx.measureText(chars.join('') + '…').width > width) {
        chars.pop();
      }
      line = chars.join('') + '…';
    }
    ctx.fillText(line, x, size * 0.57 + i * lineHeight);
  }

  return clipped;
}

let rendering = 0;

export async function renderCanvas(canvas: ReplyCanvas, values: Values, avatar?: () => Promise<Buffer | undefined>) {
  check(rendering < 4, '渲染任务繁忙，请重试', 429);
  rendering++;
  try {
    const { createCanvas, loadImage } = await import('@napi-rs/canvas');
    const surface = createCanvas(canvas.width, canvas.height);
    const ctx = surface.getContext('2d');

    ctx.fillStyle = canvas.background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    let clipped = false;
    const clippedKeys = new Set<string>();

    for (const layer of canvas.layers) {
      const { x, y, width, height } = layer;

      ctx.save();
      ctx.translate(x, y);
      ctx.beginPath();
      ctx.roundRect(0, 0, width, height, layer.type === 'text' ? 0 : Math.min(width / 2, height / 2, layer.radius));
      ctx.clip();
      if (layer.type === 'box') {
        ctx.fillStyle = layer.color;
        ctx.fillRect(0, 0, width, height);
      } else if (layer.type === 'text') {
        if (drawText(ctx, layer, substitute(layer.text, values))) {
          clipped = true;
          for (const match of layer.text.matchAll(token)) { clippedKeys.add(match[1]); }
        }
      } else {
        const dynamic = layer.asset === '@avatar';

        try {
          const data = dynamic ? await avatar?.() : await readFile(assetFile(layer.asset));

          check(data?.length, '未提供头像');
          const { imageSize } = await import('image-size');
          const info = imageSize(data);

          check(['png', 'jpg', 'gif', 'webp'].includes(info.type) && info.width * info.height <= 12000000, '素材格式无效或超过 1200 万像素');
          const image = await loadImage(data);
          const ratio = (layer.fit === 'cover' ? Math.max : Math.min)(width / image.width, height / image.height);
          const w = image.width * ratio,
            h = image.height * ratio;

          ctx.drawImage(image, (width - w) / 2, (height - h) / 2, w, h);
        } catch (error) {
          if (!dynamic) {
            throw error;
          }
          ctx.fillStyle = '#daf395';
          ctx.fillRect(0, 0, width, height);
          const size = Math.round(Math.min(width, height) * 0.48);

          ctx.font = 'bold ' + size + 'px sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = '#143e38';
          ctx.fillText(Array.from(values.userName || values['user.name'] || '新')[0], width / 2, height / 2);
        }
      }
      ctx.restore();
    }
    const png = await surface.encode('png');

    check(png.length <= 5242880, '渲染图片超过 5 MB，请减小画布');

    return { png, clipped, clippedKeys: [...clippedKeys] };
  } catch (error) {
    if (error instanceof ConsoleError) {
      throw error;
    }
    throw new ConsoleError('无法生成图片，请检查素材和服务端 Canvas 依赖', 422);
  } finally {
    rendering--;
  }
}

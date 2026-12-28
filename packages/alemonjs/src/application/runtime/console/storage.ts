import { markdownLimit, validMentionId, validImageSize } from './bubbles.js';
import type { MarkdownPart } from '../../../types/console-design.js';
import { validatePermission } from './permission.js';
import type { CommandPermission } from '../../../types/console-permission.js';
import type { CanvasLayer, ReplyCanvas, ReplyBlock } from '../../../types/console.js';
import { writeAtomicFileSync } from '../../../file-storage.js';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { getConfig } from '../../../common/config.js';

export class ConsoleError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}
export function check(ok: unknown, message: string, status = 400): asserts ok {
  if (!ok) {
    throw new ConsoleError(message, status);
  }
}
export const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
export function atomic(file: string, data: string | Buffer) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const target = existsSync(file) ? realpathSync(file) : file;
  writeAtomicFileSync(target, data, existsSync(target) ? statSync(target).mode & 0o777 : 0o600);
}
export const home = () => getConfig().path + '.console';
export const assetPattern = /^[a-f0-9]{64}\.(png|gif|jpg|webp)$/;
export function assetFile(id: string) {
  check(typeof id === 'string' && assetPattern.test(id), '素材编号无效');

  return join(home(), 'assets', id);
}
export function assetId(data: Buffer) {
  const ext = data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    ? 'png'
    : data.subarray(0, 3).toString('hex') === 'ffd8ff'
    ? 'jpg'
    : /^GIF8[79]a/.test(data.subarray(0, 6).toString())
    ? 'gif'
    : data.subarray(0, 4).toString() === 'RIFF' && data.subarray(8, 12).toString() === 'WEBP'
    ? 'webp'
    : '';

  check(ext && data.length > 12, '只支持 PNG、JPEG、GIF、WebP 图片');
  return hash(data) + '.' + ext;
}
export function upload(data: Buffer) {
  const id = assetId(data);
  const file = assetFile(id);

  if (!existsSync(file)) {
    atomic(file, data);
  }

  return id;
}

export type Rule = {
  permission?: CommandPermission;
  blocks?: ReplyBlock[];
  trigger: string;
  aliases: string[];
  enabled: boolean;
  text: string;
  image: string;
  help: boolean;
  automatic: boolean;
};
function string(value: unknown, max: number) {
  check(typeof value === 'string' && value.length <= max, '文本无效或过长');

  return value;
}
// Import previews can validate referenced assets before anything is written.
const storedAsset = (id: string) => existsSync(assetFile(id));
function validateImage(image: string, hasAsset: typeof storedAsset) {
  if (image) {
    if (assetPattern.test(image)) {
      check(hasAsset(image), '找不到素材');
    } else {
      check(URL.canParse(image), '图片地址无效');
      const url = new URL(image);

      check(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password, '请使用 HTTP(S) 图片地址');
    }
  }
}
function integer(n: unknown, min: number, max: number) {
  check(typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max, '画布参数超出范围');

  return n;
}
function color(value: string) {
  check(typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value), '颜色必须为六位色值');

  return value;
}
export function validateCanvas(input: unknown, hasAsset = storedAsset): ReplyCanvas {
  check(input && typeof input === 'object' && 'layers' in input && Array.isArray(input.layers) && input.layers.length <= 40, '每张图片最多 40 层');
  const spec = input as ReplyCanvas;
  const width = integer(spec.width, 200, 1600);
  const height = integer(spec.height, 160, 2000);
  let images = 0;
  const layers = spec.layers.map((layer): CanvasLayer => {
    check(layer && typeof layer === 'object', '图层无效');
    const x = integer(layer.x, 0, width - 1),
      y = integer(layer.y, 0, height - 1);
    const bounds = { x, y, width: integer(layer.width, 1, width - x), height: integer(layer.height, 1, height - y) };
    const { type } = layer;

    if (type === 'text') {
      check(layer.font === undefined || ['sans', 'serif', 'mono'].includes(layer.font), '字体无效');
      check(['left', 'center', 'right'].includes(layer.align) && typeof layer.bold === 'boolean', '文字样式无效');

      return {
        ...bounds,
        type,
        text: string(layer.text, 4000),
        ...(layer.font ? { font: layer.font } : {}),
        size: integer(layer.size, 10, 160),
        color: color(layer.color),
        align: layer.align,
        bold: layer.bold
      };
    }
    check(type === 'box' || type === 'image', '不支持的图层');
    const radius = integer(layer.radius, 0, 1000);

    if (type === 'box') {
      return { ...bounds, type, radius, color: color(layer.color) };
    }
    check(++images <= 6 && ['contain', 'cover'].includes(layer.fit) && (layer.asset === '@avatar' || hasAsset(layer.asset)), '每张设计图最多使用 6 个有效素材');

    return { ...bounds, type, radius, asset: layer.asset, fit: layer.fit };
  });

  return { width, height, background: color(spec.background), layers };
}
function required(value: unknown, max: number) {
  const text = string(value, max);
  check(text.trim(), '请补全消息内容');
  return text;
}
function publicUrl(value: unknown) {
  const text = required(value, 2048).trim();
  check(URL.canParse(text), '链接地址无效');
  const url = new URL(text);
  check(/^https?:$/.test(url.protocol) && !url.username && !url.password, '请输入不含账号密码的 HTTP(S) 地址');
  return url.href;
}
export function validateBlocks(input: unknown, hasAsset = storedAsset): ReplyBlock[] {
  check(Array.isArray(input) && input.length && input.length <= 16, '请添加 1 至 16 个消息块');
  let pixels = 0;
  let designs = 0;
  const design = (input: unknown) => {
    const canvas = validateCanvas(input, hasAsset);
    pixels += canvas.width * canvas.height;
    check(++designs <= 3 && pixels <= 4800000, '单次最多 3 张设计图，总面积不超过 480 万像素');
    return canvas;
  };
  const source = (input: unknown) => {
    const image = required(input, 2048).trim();
    validateImage(image, hasAsset);
    return image;
  };

  const validate = (item: (typeof input)[number]): ReplyBlock => {
    check(item && typeof item === 'object', '无效的消息块');
    const { type } = item;

    if (type === 'mention') {
      if (item.userId === undefined) return { type };
      const userId = required(item.userId, 128).trim();
      check(!/^(all|everyone|here|@all|@everyone)$/i.test(userId) && !/[\s<>]/.test(userId), '请填写单个用户 ID');
      return { type, userId };
    }
    if (type === 'text') {
      const text = string(item.text, 4000);
      check(text.trim(), '请填写消息块文字');
      if (item.style === undefined) return { type, text };
      check(['bold', 'italic', 'boldItalic', 'block', 'strikethrough'].includes(item.style), '文字样式无效');
      return { type, text, style: item.style };
    }
    if (type === 'markdown') {
      if (item.items === undefined) return { type, text: required(item.text, 4000) };
      check(item.text === undefined && Array.isArray(item.items) && item.items.length > 0 && item.items.length <= markdownLimit, 'Markdown 子积木数量无效');
      const items: MarkdownPart[] = item.items.map((part: MarkdownPart): MarkdownPart => {
        check(part && typeof part === 'object', '无效的 Markdown 子积木');
        const { kind } = part;
        switch (kind) {
          case 'sender':
          case 'everyone':
          case 'newline':
          case 'divider':
            return { kind };
          case 'mention': {
            const userId = required(part.userId, 128).trim();
            check(validMentionId(userId), '请填写单个用户 ID');
            return { kind, userId };
          }
          case 'image': {
            check(validImageSize(part), 'Markdown 图片显示宽高须为正整数');
            const size = { ...(part.width !== undefined && { width: part.width }), ...(part.height !== undefined && { height: part.height }) };
            if ('canvas' in part) {
              check(!('url' in part), '图片只能选择一种来源');
              return { kind, canvas: design(part.canvas), ...size };
            }
            return { kind, url: source(part.url), ...size };
          }
          case 'link':
            return { kind, text: required(part.text, 256), url: publicUrl(part.url) };
          case 'button':
            return { kind, text: required(part.text, 80), command: required(part.command, 256) };
          case 'text':
          case 'raw':
          case 'title':
          case 'subtitle':
          case 'bold':
          case 'italic':
          case 'strike':
          case 'list':
          case 'quote':
          case 'code':
            return { kind, text: required(part.text, 4000) };
          default:
            throw new ConsoleError('未知 Markdown 子积木');
        }
      });
      check(items.reduce((n, p) => n + ('text' in p ? p.text.length : 0), 0) <= 4000, 'Markdown 文字超过 4000 字');
      return { type, items };
    }
    if (type === 'link') return { type, text: required(item.text, 256), url: publicUrl(item.url) };
    if (type === 'audio' || type === 'video' || type === 'attachment') return { type, url: publicUrl(item.url) };
    if (type === 'embed') return { type, title: required(item.title, 128), text: required(item.text, 4000) };
    if (type === 'buttons' || type === 'select') {
      check(Array.isArray(item.items) && item.items.length > 0 && item.items.length <= 25, '按钮或选项数量无效');
      const choices = item.items.map((entry: unknown) => {
        check(entry && typeof entry === 'object' && 'label' in entry && 'value' in entry, '按钮或选项无效');
        return { label: required(entry.label, 80), value: required(entry.value, type === 'buttons' ? 2048 : 100) };
      });
      if (type === 'buttons') {
        const rows: unknown = item.rowSizes === undefined ? [choices.length] : item.rowSizes;
        check(
          Array.isArray(rows) &&
            rows.length > 0 &&
            rows.length <= 5 &&
            rows.every(size => Number.isInteger(size) && size > 0 && size <= 5) &&
            rows.reduce((sum, n) => sum + n, 0) === choices.length,
          '按钮组应有 1 至 5 行，每行 1 至 5 个按钮'
        );
        return {
          type,
          ...(rows.length > 1 ? { rowSizes: rows } : {}),
          items: choices.map((choice, i) => {
            const kind = item.items[i].kind;
            check(kind === 'command' || kind === 'link', '按钮类型无效');
            return { ...choice, kind, value: kind === 'link' ? publicUrl(choice.value) : required(choice.value, 256) };
          })
        };
      }
      check(new Set(choices.map(x => x.value)).size === choices.length, '选项值不能重复');
      return { type, customId: required(item.customId, 100), placeholder: required(item.placeholder, 100), items: choices };
    }
    if (type === 'image') return { type, image: source(item.image) };
    check(type === 'canvas', '不支持的消息块');
    return { type, canvas: design(item.canvas) };
  };
  return input.map((item, index) => {
    const block = validate(item);
    check(item.newBubble === undefined || item.newBubble === true, '气泡分隔标记无效');
    if (index && item.newBubble) block.newBubble = true;
    return block;
  });
}
export function validateRules(input: unknown, hasAsset = storedAsset): Rule[] {
  check(Array.isArray(input) && input.length <= 300, '最多保存 300 条指令');
  const names = new Set<string>();
  let hasHelp = false;
  const result = input.map(item => {
    check(item && Array.isArray(item.aliases) && item.aliases.length <= 20, '请检查别名，最多 20 个');
    const [trigger, ...aliases] = [item.trigger, ...item.aliases].map(value => {
      const name = string(value, 100).trim();

      check(name && !/[\r\n]/.test(name) && !names.has(name), '触发词不能为空、重复或换行');
      names.add(name);

      return name;
    });
    const permission = item.permission === null || item.permission === undefined ? {} : { permission: validatePermission(item.permission) };
    const text = string(item.blocks !== undefined ? '' : item.text, 4000);
    const image = string(item.blocks !== undefined ? '' : item.image, 2048);

    validateImage(image, hasAsset);
    const { enabled, help } = item;
    const automatic = item.blocks !== undefined ? false : item.automatic;

    check([enabled, help, automatic].every(x => typeof x === 'boolean') && (!automatic || help) && (!help || !hasHelp), '帮助设置无效');
    if (help) {
      hasHelp = true;
    }
    if (item.blocks !== undefined) {
      const blocks = validateBlocks(item.blocks, hasAsset);

      return { ...permission, trigger, aliases, text: '', image: '', enabled, help, automatic: false, blocks };
    }
    check(text.trim() || image || automatic, '请添加文字或图片');

    return { ...permission, trigger, aliases, text, image, enabled, help, automatic };
  });

  check(Buffer.byteLength(JSON.stringify(result)) < 900000, '内容超过总容量限制');

  return result;
}
const rulesFile = () => join(home(), 'rules.json');
let cache: { file: string; rules: Rule[]; lookup: Map<string, Rule> };

function index(file: string, rules: Rule[]) {
  const lookup = new Map<string, Rule>();

  for (const rule of rules) {
    if (rule.enabled) {
      for (const name of [rule.trigger, ...rule.aliases]) {
        lookup.set(name, rule);
      }
    }
  }

  return (cache = { file, rules, lookup });
}
export function content(refresh = false) {
  const file = rulesFile();

  if (!refresh && cache?.file === file) {
    return cache;
  }
  if (!existsSync(file)) {
    return index(file, []);
  }
  try {
    const stored = JSON.parse(readFileSync(file, 'utf8'));

    check(stored.version === 1, '未知版本');

    return index(file, validateRules(stored.rules));
  } catch {
    throw new ConsoleError('规则文件异常，请检查 rules.json，已禁止覆盖', 409);
  }
}
export function saveRules(input: unknown) {
  const file = rulesFile();
  const rules = validateRules(input);

  atomic(file, JSON.stringify({ version: 1, rules }, null, 2));
  index(file, rules);
}

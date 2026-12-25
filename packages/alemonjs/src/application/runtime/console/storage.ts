import { simulation } from './diagnostics.js';
import { validatePermission } from './permission.js';
import type { CommandPermission } from '../../../types/console-debug.js';
import type { CanvasLayer, ReplyCanvas, ReplyBlock } from '../../../types/console.js';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync, mkdirSync, realpathSync, statSync } from 'node:fs';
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
  const tmp = target + '.' + randomUUID() + '.tmp';

  try {
    writeFileSync(tmp, data, { flag: 'wx', mode: existsSync(target) ? statSync(target).mode & 0o777 : 0o600 });
    renameSync(tmp, target);
  } finally {
    if (existsSync(tmp)) {
      unlinkSync(tmp);
    }
  }
}
export const home = () => simulation.getStore()?.home ?? getConfig().path + '.console';
export const assetPattern = /^[a-f0-9]{64}\.(png|gif|jpg|webp)$/;
export function assetFile(id: string) {
  check(typeof id === 'string' && assetPattern.test(id), '素材编号无效');

  return join(home(), 'assets', id);
}
export function upload(data: Buffer) {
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
  const id = hash(data) + '.' + ext;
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
function validateImage(image: string) {
  if (image) {
    if (assetPattern.test(image)) {
      check(existsSync(assetFile(image)), '找不到素材');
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
export function validateCanvas(input: unknown): ReplyCanvas {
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
    check(
      ++images <= 6 && ['contain', 'cover'].includes(layer.fit) && (layer.asset === '@avatar' || existsSync(assetFile(layer.asset))),
      '每张设计图最多使用 6 个有效素材'
    );

    return { ...bounds, type, radius, asset: layer.asset, fit: layer.fit };
  });

  return { width, height, background: color(spec.background), layers };
}
export function validateBlocks(input: unknown): ReplyBlock[] {
  check(Array.isArray(input) && input.length && input.length <= 16, '请添加 1 至 16 个消息块');
  let pixels = 0;
  let designs = 0;

  return input.map((item): ReplyBlock => {
    check(item && typeof item === 'object', '无效的消息块');
    const { type } = item;

    if (type === 'mention') {
      return { type };
    }
    if (type === 'text') {
      const text = string(item.text, 4000);

      check(text.trim(), '请填写消息块文字');

      return { type, text };
    }
    if (type === 'image') {
      const image = string(item.image, 2048);

      check(image, '请选择图片');
      validateImage(image);

      return { type, image };
    }
    check(type === 'canvas', '不支持的消息块');
    const canvas = validateCanvas(item.canvas);

    pixels += canvas.width * canvas.height;
    check(++designs <= 3 && pixels <= 4800000, '单次最多 3 张设计图，总面积不超过 480 万像素');

    return { type, canvas };
  });
}
export function validateRules(input: unknown): Rule[] {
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

    validateImage(image);
    const { enabled, help } = item;
    const automatic = item.blocks !== undefined ? false : item.automatic;

    check([enabled, help, automatic].every(x => typeof x === 'boolean') && (!automatic || help) && (!help || !hasHelp), '帮助设置无效');
    if (help) {
      hasHelp = true;
    }
    if (item.blocks !== undefined) {
      const blocks = validateBlocks(item.blocks);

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

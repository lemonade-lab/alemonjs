import { existsSync, readFileSync, statSync } from 'node:fs';
import { imagesIn } from './bubbles.js';
import { assetFile, assetId, assetPattern, check, saveRules, upload, validateRules, type Rule } from './storage.js';

const maxFile = 32 * 1024 * 1024;
const maxImage = 5 * 1024 * 1024;
const stored = (id: string) => existsSync(assetFile(id));

function referenced(rules: Rule[]) {
  const ids = new Set<string>();
  for (const rule of rules) {
    if (assetPattern.test(rule.image)) ids.add(rule.image);
    for (const block of rule.blocks ?? []) {
      for (const part of imagesIn(block)) {
        if (part.type === 'image') {
          if (assetPattern.test(part.image)) ids.add(part.image);
        } else {
          for (const layer of part.canvas.layers) if (layer.type === 'image' && layer.asset !== '@avatar') ids.add(layer.asset);
        }
      }
    }
  }
  return ids;
}

export function exportRules(current: Rule[], triggers: unknown) {
  check(Array.isArray(triggers) && triggers.length && triggers.length <= current.length, '请选择要导出的指令');
  const selected = new Set(triggers);
  const rules = current.filter(rule => selected.has(rule.trigger));
  check(rules.length === triggers.length, '指令已变化，请刷新后重试');
  const assets: Record<string, string> = {};
  const bundle = { version: 1, rules, assets };
  let bytes = Buffer.byteLength(JSON.stringify(bundle));
  for (const id of referenced(rules)) {
    const path = assetFile(id);
    const { size } = statSync(path);
    bytes += 4 * Math.ceil(size / 3) + id.length + 6;
    check(size <= maxImage && bytes <= maxFile, '文件超过 32 MiB，请分批导出');
    const image = readFileSync(path);
    check(assetId(image) === id, '素材内容与编号不一致');
    assets[id] = image.toString('base64');
  }
  return bundle;
}

export function planImport(current: Rule[], bundle: { version?: unknown; rules?: unknown; assets?: unknown }) {
  check(bundle?.version === 1, '请选择版本 1 的自定义指令 JSON 文件');
  const assets = bundle.assets ?? {};
  check(typeof assets === 'object' && !Array.isArray(assets), '素材列表无效');
  const files = new Map<string, Buffer>();
  for (const [id, encoded] of Object.entries(assets)) {
    check(assetPattern.test(id) && typeof encoded === 'string' && encoded.length <= 4 * Math.ceil(maxImage / 3), '素材编号或大小无效');
    const data = Buffer.from(encoded, 'base64');
    check(data.length <= maxImage && data.toString('base64') === encoded && assetId(data) === id, '素材内容校验失败');
    files.set(id, data);
  }
  const rules = validateRules(bundle.rules, id => files.has(id) || stored(id));
  check(rules.length, '文件中没有指令');
  const used = referenced(rules);
  for (const id of files.keys()) check(used.has(id), '文件包含未引用的素材');
  const owners = new Map<string, string>();
  for (const rule of current) for (const name of [rule.trigger, ...rule.aliases]) owners.set(name, rule.trigger);
  const help = current.find(rule => rule.help);
  const entries = rules.map(rule => {
    const { trigger, aliases, enabled } = rule;
    const name = [trigger, ...aliases].find(key => owners.has(key) && owners.get(key) !== trigger);
    const reason = name ? '「' + name + '」已由「' + owners.get(name) + '」使用' : rule.help && help && help.trigger !== trigger ? '已有旧版帮助指令' : '';
    const status = reason ? 'skip' : owners.has(trigger) ? 'replace' : 'add';
    return { trigger, aliases, enabled, scope: rule.permission?.scope ?? 'all', status, reason };
  });
  return { rules, entries, files };
}

export function commitImport(current: Rule[], bundle: Parameters<typeof planImport>[1], replace: unknown) {
  check(typeof replace === 'boolean', '请指定同名指令处理方式');
  const { rules, entries, files } = planImport(current, bundle);
  const accepted = rules.filter((_, i) => entries[i].status === 'add' || (replace && entries[i].status === 'replace'));
  check(accepted.length, '没有可以导入的指令');
  const merged = new Map(current.map(rule => [rule.trigger, rule]));
  for (const rule of accepted) merged.set(rule.trigger, rule);
  const next = validateRules([...merged.values()], id => files.has(id) || stored(id));
  for (const id of referenced(accepted)) {
    const data = files.get(id);
    if (data) upload(data);
  }
  saveRules(next);
}

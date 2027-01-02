import { basename, join } from 'node:path';
import { resolvePackageDir } from '../load-modules/loadChild.js';
import { isValidPackageName } from '../http/routers/utils.js';
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { getConfig } from '../../../common/config.js';
import { validateAccessConfig } from '../../../common/access-policy.js';
import { normalizeAppsConfig } from '../../../common/apps-config.js';
import { processorRepeatedEventTime, processorRepeatedUserTime } from '../../../common/variable.js';
import { mapping, mergeConfig, moveConfigSections, readConfigFiles, writeConfigFiles } from '../../../common/config-files.js';
import { check, ConsoleError } from './storage.js';

export const fields = [
  { path: 'language', title: '框架语言', initial: 'zh-CN', options: ['zh-CN', 'en-US'], hint: '控制框架提示消息的语言' },
  { path: 'serverPort', title: '管理服务端口', initial: 0, hint: '1–65535，清空恢复默认', restart: true },
  { path: 'autoPort', title: '自动选择端口', initial: false, hint: '端口占用时尝试下一个端口', restart: true },
  { path: 'processor.repeated_event_time', title: '消息去重窗口', initial: processorRepeatedEventTime, hint: '同一条消息的去重时间（毫秒）' },
  { path: 'processor.repeated_user_time', title: '用户操作间隔', initial: processorRepeatedUserTime, hint: '同一用户连续操作间隔（毫秒），独立限流策略优先' },
  { path: 'processor.channelMentionOnly', title: '群聊需要 @', initial: false, hint: '仅在被提及时响应群消息' },
  { path: 'processor.accessDiagnostics', title: '记录访问诊断', initial: false, hint: '在日志中记录访问策略拒绝原因' },
  { path: 'disabled_selects.message.create', title: '停用群聊消息', initial: false, hint: '停止处理群聊消息事件' },
  { path: 'disabled_selects.private.message.create', title: '停用私聊消息', initial: false, hint: '停止处理私聊消息事件' }
];
function keys(path: string) {
  const [head, ...rest] = path.split('.');

  return rest.length ? [head, rest.join('.')] : [head];
}
export function settings() {
  const cfg = getConfig();

  check(cfg.path, '当前环境没有配置文件');
  void cfg.storedValue;
  const snapshot = readConfigFiles(cfg.path);
  const { data, revision: raw } = snapshot;
  const doc = snapshot.files.length === 1 ? snapshot.files[0].doc : YAML.parseDocument(YAML.stringify(data));
  const apps = normalizeAppsConfig(data.apps);
  const values = Object.fromEntries(
    fields.map(f => {
      const val = keys(f.path).reduce((o, k) => o?.[k], data);

      return [f.path, typeof val === typeof f.initial ? val : null];
    })
  );

  return { snapshot, doc, raw, apps, values, data, authorize: undefined as (() => void) | undefined, beforeWrite: undefined as (() => void) | undefined };
}
type Settings = ReturnType<typeof settings>;
// Match getAppConfig's top-level package namespace. Do not infer fields from YAML.
export function pluginFields(s: Settings, name: string) {
  if (!isValidPackageName(name) || ['apps', 'processor', 'main', 'disabled_selects', 'constructor', 'prototype', '__proto__'].includes(name)) {
    return [];
  }
  const dir = resolvePackageDir(name);

  if (!dir) {
    return [];
  }
  try {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const defs = manifest.alemonjs?.config;

    if (manifest.name !== name || !Array.isArray(defs)) {
      return [];
    }

    return defs.flatMap(def => {
      const key = def?.name;

      if (
        typeof key !== 'string'
        || !/^[a-zA-Z][a-zA-Z0-9_-]*$/.test(key)
        || Object.hasOwn(Object.prototype, key)
        || !['string', 'number', 'boolean'].includes(def.type)
      ) {
        return [];
      }
      const secret = !!def.secret || /token|password|passwd|secret|key|cookie|credential|authorization|session/i.test(key);
      const value = s.data[name]?.[key];

      return [
        {
          key,
          type: def.type,
          title: typeof def.description === 'string' ? def.description : key,
          required: !!def.required,
          secret,
          value: !secret && typeof value === def.type ? value : null
        }
      ];
    });
  } catch {
    return [];
  }
}
function commit(s: Settings) {
  const cfg = getConfig();
  const output = s.doc.toString({ lineWidth: 0 });

  try {
    const value = YAML.parse(output);

    validateAccessConfig(value);
    normalizeAppsConfig(value.apps);
  } catch {
    throw new ConsoleError('修改未通过配置校验，原文件未改动');
  }
  check(readConfigFiles(cfg.path).revision === s.raw, '配置已更新，请刷新', 409);
  s.beforeWrite?.();
  writeConfigFiles(s.snapshot, YAML.parse(output), output);
  cfg.reload();
}
function validateField(field: (typeof fields)[number], value: unknown) {
  const { path } = field;

  check(typeof value === typeof field.initial, '配置类型无效');
  if (typeof value === 'string') {
    check(field.options?.includes(value), '语言无效');
  }
  if (typeof value === 'number') {
    check(Number.isSafeInteger(value) && (path === 'serverPort' ? value >= 1 && value <= 65535 : value >= 0 && value <= 2147483647), '数值超出范围');
  }
}
export function configure(s: Settings, changes: Record<string, unknown>) {
  check(changes && Object.keys(changes).length, '没有更改');
  for (const [path, value] of Object.entries(changes)) {
    const field = fields.find(f => f.path === path);

    check(field, '不支持的配置项');
    const key = keys(path);

    if (key.length > 1 && s.doc.has(key[0])) {
      check(YAML.isMap(s.doc.get(key[0], true)), '旧配置结构需要手动编辑');
    }
    if (value === null) {
      s.doc.deleteIn(key);
      continue;
    }
    validateField(field, value);
    s.doc.setIn(key, value);
  }
  commit(s);
}
// Upgrade a legacy list only when its options are actually edited. Reuse YAML nodes and comments.
function appMap(s: Settings) {
  const node = s.doc.get('apps', true);

  if (YAML.isMap(node)) {
    return node;
  }
  check(YAML.isSeq(node) && node.items.length === s.apps.length, '旧插件列表含无效或重复项，请先检查');
  const map = new YAML.YAMLMap();

  map.comment = node.comment;
  map.commentBefore = node.commentBefore;
  for (const entry of node.items) {
    if (YAML.isScalar(entry) && typeof entry.value === 'string') {
      map.add(new YAML.Pair(entry, s.doc.createNode(true)));
    } else {
      check(YAML.isMap(entry), '无法安全转换旧插件列表');
      const name = entry.get('name');

      entry.delete('name');
      map.add(new YAML.Pair(name, entry));
    }
  }
  s.doc.set('apps', map);

  return map;
}
export function configureApp(s: Settings, name: string, patch: Record<string, unknown>, business: Record<string, unknown> = {}) {
  const app = s.apps.find(a => a.name === name);

  check(app && name !== 'main' && patch, '只能操作配置中的插件');
  if (Object.keys(business).length) {
    const schema = pluginFields(s, name);

    check(!s.doc.has(name) || YAML.isMap(s.doc.get(name, true)), '插件配置不是普通对象，无法安全编辑');
    for (const [key, value] of Object.entries(business)) {
      const field = schema.find(f => f.key === key);

      check(typeof value === field?.type, '未声明的插件字段或类型不匹配');
      check(typeof value !== 'string' || (value.length <= 8192 && (!field.required || value.trim())), '请检查插件必填项和长度');
      s.doc.setIn([name, key], value);
    }
  }
  if (!Object.keys(patch).length) {
    commit(s);

    return;
  }
  const map = appMap(s);
  const existing = map.get(name, true);

  check(YAML.isMap(existing) || (YAML.isScalar(existing) && typeof existing.value === 'boolean'), '不支持此配置结构');
  if (YAML.isScalar(existing)) {
    const entry = s.doc.createNode({ enabled: app.enabled });

    entry.comment = existing.comment;
    entry.commentBefore = existing.commentBefore;
    map.set(name, entry);
  }
  for (const [key, value] of Object.entries(patch)) {
    const path = ['apps', name, key];

    if (key === 'access') {
      if (value === null) { s.doc.deleteIn(path); } else {
        check(mapping(value), '无效范围');
        s.doc.setIn(path, value);
      }
    } else if (key === 'prefix') {
      check(typeof value === 'string' && value.length <= 64 && !/\s/.test(value), '前缀不能含空白');
      if (value) {
        s.doc.setIn(['apps', name, 'command', 'prefix'], value);
      } else if (app.command) {
        check(Object.keys(app.command).length === 1, '该前缀包含其他格式规则，请在 YAML 中移除');
        s.doc.deleteIn(['apps', name, 'command']);
      }
    } else if (key === 'channelMentionOnly' && value === null) {
      s.doc.deleteIn(path);
    } else {
      check(key === 'order' ? Number.isSafeInteger(value) : ['enabled', 'channelMentionOnly'].includes(key) && typeof value === 'boolean', '无效的插件选项');
      s.doc.setIn(path, value);
    }
  }
  commit(s);
}

function validateTree(value: unknown, depth = 0) {
  check(depth < 64, '配置层级过深');
  if (typeof value === 'number') {
    check(Number.isFinite(value), '配置数值无效');
  }
  if (!value || typeof value !== 'object') {
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    check(!['__proto__', 'constructor', 'prototype'].includes(key), '配置包含保留键');
    validateTree(child, depth + 1);
  }
}

function validScope(s: Settings, name: string) {
  return (
    isValidPackageName(name)
    && s.apps.some(app => app.name === name)
    && !['apps', 'processor', 'main', 'disabled_selects', 'constructor', 'prototype', '__proto__'].includes(name)
    && !fields.some(f => keys(f.path)[0] === name)
  );
}

export function configLocation(s: Settings, name: string) {
  const [main, ...parts] = s.snapshot.files;

  if (basename(main.file) !== 'alemon.config.yaml' || !validScope(s, name)) {
    return null;
  }

  return {
    main: Object.hasOwn(main.value, name),
    fragments: parts.filter(f => Object.hasOwn(f.value, name)).map(f => basename(f.file))
  };
}

export function configMoveNames(s: Settings, action: 'split' | 'merge', input: { name?: string; names?: string[]; all?: boolean }) {
  const { name, names, all } = input;

  check([name, names, all].filter(v => v !== undefined).length === 1, '请选择一种移动范围');
  if (all !== undefined) {
    check(action === 'merge' && all === true, '无效的合并范围');
    const fragments = s.apps.map(app => app.name).filter(key => configLocation(s, key)?.fragments.length);

    check(fragments.length, '没有可合并的插件配置');

    return fragments;
  }
  const selected = names === undefined ? [name] : names;

  check(
    Array.isArray(selected) && selected.length && selected.length <= s.apps.length && new Set(selected).size === selected.length,
    '请选择有效且不重复的插件'
  );
  for (const key of selected) {
    check(typeof key === 'string', '插件名无效');
    const location = configLocation(s, key);

    check(location, '请选择有效插件并使用 alemon.config.yaml 主文件');
    check(action === 'split' ? location.main : location.fragments.length, '所选插件没有可移动的配置节');
  }

  return selected;
}

export function moveConfigs(s: Settings, names: string[], split: boolean) {
  try {
    s.beforeWrite?.();
    moveConfigSections(s.snapshot, names, split);
  } catch {
    throw new ConsoleError('配置移动失败，请刷新并检查文件权限、目标路径及 YAML 锚点引用');
  }
  getConfig().reload();
}

type TransferInput = { name?: string; names?: string[]; yaml?: string };

function parseImport(input: TransferInput) {
  let patch: unknown;

  check(typeof input.yaml === 'string' && Buffer.byteLength(input.yaml) <= 1024 * 1024, '请选择不超过 1 MiB 的 YAML 文件');
  try {
    patch = YAML.parse(input.yaml, { maxAliasCount: 0, prettyErrors: false });
  } catch {
    throw new ConsoleError('无法读取 YAML，请检查格式并展开别名');
  }
  check(mapping(patch) && Object.keys(patch).length, '配置必须是非空映射');

  return patch;
}

export function configPlugins(s: Settings, source = s.data) {
  return s.apps.map(app => app.name).filter(key => validScope(s, key) && Object.hasOwn(source, key) && mapping(source[key]));
}

export function previewImport(s: Settings, input: TransferInput) {
  return configPlugins(s, parseImport(input));
}

export function transferNames(s: Settings, { name, names }: TransferInput) {
  if (names === undefined) {
    check(typeof name === 'string', '请选择配置范围');
    if (name) {
      check(validScope(s, name), '无效的插件范围');
    }

    return name ? [name] : undefined;
  }
  check(name === undefined && Array.isArray(names) && names.length && names.length <= s.apps.length, '请选择有效的插件范围');
  check(new Set(names).size === names.length && names.every(key => typeof key === 'string' && validScope(s, key)), '插件范围无效或重复');

  return names;
}

export function transferConfig(s: Settings, action: 'import' | 'export', input: TransferInput, selected: string[] | undefined) {
  const source = action === 'export' ? s.data : parseImport(input);

  if (action === 'import' && input.name) {
    check(Object.keys(source).length === 1, '文件必须只包含所选插件的配置节');
  }
  // A selection never falls back to the entire document, even if one section is missing.
  const patch = selected
    ? Object.fromEntries(
        selected.map(key => {
          check(Object.hasOwn(source, key) && (mapping(source[key]) || (action === 'export' && input.name)), '所选插件缺少有效的业务配置');

          return [key, source[key]];
        })
      )
    : source;

  if (action === 'export') {
    return YAML.stringify(patch, { lineWidth: 0, aliasDuplicateObjects: false });
  }
  validateTree(patch);
  for (const field of fields) {
    const [root, child] = keys(field.path);

    if (!Object.hasOwn(patch, root)) {
      continue;
    }
    if (child) {
      check(mapping(patch[root]), '配置节格式无效');
    }
    const value = child ? patch[root][child] : patch[root];

    if (value !== undefined) {
      validateField(field, value);
    }
  }
  const next = mergeConfig(s.data, patch);

  if (Object.hasOwn(patch, 'apps')) {
    check(mapping(next.apps) || Array.isArray(next.apps), '插件列表格式无效');
    try {
      check(normalizeAppsConfig(next.apps).length === Object.keys(next.apps).length, '插件列表无效');
    } catch {
      throw new ConsoleError('插件列表无效');
    }
  }
  try {
    validateAccessConfig(next);
  } catch {
    throw new ConsoleError('访问策略无效');
  }
  s.beforeWrite?.();
  writeConfigFiles(s.snapshot, next);
  getConfig().reload();
}

export function changeManagedApp(s: Settings, name: string, add: boolean, removeConfig = false) {
  if (s.doc.get('apps') === undefined || s.doc.get('apps') === null) {
    s.doc.set('apps', s.doc.createNode({}));
  }
  const map = appMap(s);

  if (add) {
    check(!map.has(name), '插件已配置');
    map.set(name, s.doc.createNode(true));
  } else {
    map.delete(name);
    if (removeConfig) {
      s.doc.delete(name);
    }
  }
  commit(s);
}

export function restoreConfiguration(s: Settings, data: Record<string, unknown>) {
  validateTree(data);
  for (const field of fields) {
    const value = keys(field.path).reduce((v, k) => v?.[k], data);

    if (value !== undefined) { validateField(field, value); }
  }
  validateAccessConfig(data);
  normalizeAppsConfig(data.apps);
  check(settings().raw === s.raw, '配置已变化', 409);
  s.beforeWrite?.();
  writeConfigFiles(s.snapshot, data);
  getConfig().reload();
}

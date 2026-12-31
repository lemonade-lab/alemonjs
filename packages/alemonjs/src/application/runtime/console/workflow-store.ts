import { invalidMention } from './bubbles.js';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Predicate, WorkflowAction, Workflow, Operation, Destination, Condition } from '../../../types/workflow.js';
import { atomic, check, home, hash, ConsoleError, validateBlocks } from './storage.js';
import { listChildrenApps, isRuntimeAppEventReady } from '../store.js';

export const hookFile = (id: string) => join(home(), 'hooks', hash(id));

export function outputText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype &&
      Object.entries(value).every(
        ([key, v]) => /^[\w-]{1,64}$/.test(key) && ['string', 'boolean', 'number'].includes(typeof v) && (typeof v !== 'number' || Number.isFinite(v))
      ),
    '动作返回字段无效'
  );

  return JSON.stringify(value);
}
export function capabilities() {
  const entries: { id: string; app: string; title: string; example: string; action: WorkflowAction }[] = [];

  for (const child of listChildrenApps()) {
    if (!isRuntimeAppEventReady(child.name)) {
      continue;
    }
    for (const [key, action] of Object.entries(child.register?.consoleActions ?? {})) {
      if (!/^[\w.-]{1,64}$/.test(key) || typeof action?.run !== 'function' || typeof action.title !== 'string') {
        continue;
      }
      try {
        const example = outputText(action.example);

        entries.push({ id: child.name + ':' + key, app: child.name, title: action.title.slice(0, 100), example: example.slice(0, 2000), action });
      } catch {
        continue;
      }
    }
  }

  return entries;
}
export function field(v: unknown, label: string, max = 128, optional = false) {
  check(typeof v === 'string' && v.length <= max && (optional || v.trim()), label + ' 无效或过长');

  return v;
}
export function destination(d: Destination): Destination {
  check(['group', 'channel', 'direct', 'c2c'].includes(d?.scope), '请选择会话类型');

  return {
    scope: d.scope,
    platform: field(d.platform, '平台').trim(),
    botId: field(d.botId, '机器人 ID').trim(),
    targetId: field(d.targetId, '目标 ID').trim()
  };
}
export function operations(steps: Workflow['steps']): Operation[] {
  return steps.flatMap(s => (s.kind === 'if' ? [...s.yes, ...(s.branches ?? []).flatMap(b => b.then), ...s.no] : [s]));
}
export function validateFlow(w: Workflow): Workflow {
  check(w && typeof w.id === 'string' && /^[\w-]{1,64}$/.test(w.id) && typeof w.enabled === 'boolean', '任务标识或状态无效');
  const name = field(w.name, '任务名称', 60).trim();
  const t = w.trigger;

  check(t?.kind === 'webhook' || t?.kind === 'timer', '工作流仅支持 Webhook 或定时触发');
  let trigger: Workflow['trigger'];

  if (t.kind === 'webhook') {
    trigger = { kind: t.kind, target: destination(t.target) };
  } else {
    check(typeof t.at === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t.at), '请选择定时时间');
    check(Array.isArray(t.days) && t.days.length > 0 && t.days.length <= 7 && t.days.every(d => Number.isInteger(d) && d >= 0 && d <= 6), '请选择执行日');
    trigger = { kind: t.kind, at: t.at, days: [...new Set(t.days)], target: destination(t.target) };
  }
  let count = 0;
  const op = (o: Operation): Operation => {
    check(++count <= 24, '每个工作流最多 24 个节点');
    if (o?.kind === 'delay') {
      check(Number.isInteger(o.seconds) && o.seconds >= 1 && o.seconds <= 3600, '延时范围为 1 至 3600 秒');

      return { kind: o.kind, seconds: o.seconds };
    }
    if (o?.kind === 'send') {
      if (o.blocks !== undefined) {
        const blocks = validateBlocks(o.blocks);

        check(
          !blocks.some(b => invalidMention(b, trigger.target.scope === 'c2c' || trigger.target.scope === 'direct')),
          '工作流群消息只能提及指定用户，私信不支持提及'
        );

        return { kind: o.kind, blocks };
      }

      return { kind: o.kind, text: field(o.text, '消息内容', 4000) };
    }
    check(o?.kind === 'call', '未知操作');

    return { kind: o.kind, action: field(o.action, '插件动作', 320), input: field(o.input, '动作参数', 2000, true) };
  };

  check(Array.isArray(w.steps) && w.steps.length > 0 && w.steps.length <= 24, '请配置 1 至 24 个节点');
  const predicate = (r: Predicate): Predicate => {
    check(
      typeof r?.field === 'string' &&
        (['text', 'userId', 'userName', 'master', 'mention', 'scope', 'targetId', 'guildId', 'platform', 'botId', 'time', 'result', 'trigger'].includes(
          r.field
        ) ||
          /^(result|payload)\.[\w-]{1,64}$/.test(r.field)) &&
        ['eq', 'ne', 'contains', 'prefix', 'gt', 'lt'].includes(r.operator),
      '无效的判断条件'
    );

    return { field: r.field, operator: r.operator, value: field(r.value, '条件值', 500, true) };
  };
  const mode = (v: string): 'any' | 'all' => {
    check(v === 'all' || v === 'any', '请选择条件关系');

    return v;
  };
  const steps = w.steps.map((s: Condition | Operation): Condition | Operation => {
    if (s?.kind !== 'if') {
      return op(s);
    }
    const { extra = [], branches = [] } = s;

    check(
      ++count <= 24 &&
        Array.isArray(extra) &&
        extra.length <= 7 &&
        Array.isArray(branches) &&
        branches.length <= 6 &&
        Array.isArray(s.yes) &&
        Array.isArray(s.no) &&
        s.yes.length + s.no.length + branches.length > 0,
      '每组最多 8 个条件、6 个额外分支，请配置动作'
    );
    const other = branches.map(b => {
      check(Array.isArray(b?.rules) && b.rules.length && b.rules.length <= 8 && Array.isArray(b.then) && b.then.length, '额外分支需要 1 至 8 个条件及执行动作');

      return { mode: mode(b.mode), rules: b.rules.map(predicate), then: b.then.map(op) };
    });

    return {
      kind: 'if',
      ...predicate(s),
      ...(s.mode !== undefined ? { mode: mode(s.mode) } : {}),
      ...(extra.length ? { extra: extra.map(predicate) } : {}),
      ...(other.length ? { branches: other } : {}),
      yes: s.yes.map(op),
      no: s.no.map(op)
    };
  });

  for (const item of operations(steps)) {
    check(item.kind !== 'call' || !item.action.startsWith('plugin:'), '插件动态变量需要消息事件，请使用插件动作');
  }

  return { id: w.id, name, enabled: w.enabled, trigger, steps };
}
function validateAll(input: unknown) {
  check(Array.isArray(input) && input.length <= 50, '最多 50 个工作流');
  const list = input.map(validateFlow);

  check(new Set(list.map(w => w.id)).size === list.length, '工作流标识重复');

  return list;
}
type Kind = Workflow['trigger']['kind'];
let cache: { root: string; list: Workflow[]; active: Map<Kind, Workflow[]>; schedule: string };
let onScheduleChange: ((enabled: boolean) => void) | undefined;

export function watchSchedule(listener?: (enabled: boolean) => void) {
  onScheduleChange = listener;
}

function install(root: string, list: Workflow[]) {
  const active = new Map<Kind, Workflow[]>();
  for (const w of list) {
    if (!w.enabled) continue;
    const kind = w.trigger.kind;
    if (!active.has(kind)) active.set(kind, []);
    active.get(kind).push(w);
  }
  const schedule = JSON.stringify(active.get('timer')?.map(w => [w.id, w.trigger]) ?? []);
  const changed = cache?.schedule !== schedule || cache.root !== root;
  cache = { root, list, active, schedule };
  if (changed) onScheduleChange?.(active.has('timer'));
  return list;
}

export function activeFlows(kind: Kind): readonly Workflow[] {
  flows();
  return cache.active.get(kind) ?? empty;
}
const empty: readonly Workflow[] = [];

// Keep old event definitions on disk for migration without exposing or scheduling them.
type StoredFlow = { id: string; trigger: { kind: string } };
function readStored(root: string) {
  const path = join(root, 'workflows.json');
  const data = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { version: 1, flows: [] };
  check(data?.version === 1 && Array.isArray(data.flows), '工作流文件无效');
  const legacy: StoredFlow[] = [];
  const current: StoredFlow[] = [];
  for (const w of data.flows) {
    if (['message', 'join', 'leave'].includes(w?.trigger?.kind)) legacy.push(w);
    else current.push(w);
  }
  return { legacy, current };
}
export function flows(refresh = false): Workflow[] {
  const root = home();
  if (!refresh && root === cache?.root) return cache.list;
  try {
    return install(root, validateAll(readStored(root).current));
  } catch {
    install(root, []);
    throw new ConsoleError('workflows.json 无效，已暂停工作流，请检查文件', 409);
  }
}
export function saveFlows(input: unknown) {
  const list = validateAll(input);
  const root = home();
  const { legacy } = readStored(root);
  check(!legacy.some(old => list.some(w => w.id === old.id)), '工作流标识与旧事件任务重复');
  atomic(join(root, 'workflows.json'), JSON.stringify({ version: 1, flows: [...list, ...legacy] }, null, 2));
  install(root, list);
}

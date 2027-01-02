import { runtimeScope } from '../../../common/runtime-scope.js';
import { policies } from './operations-policy.js';
import { matchesEventText } from '../event-regexp.js';

const counts = new Map<string, { calls: number; ok: number; denied: number; elapsed: number }>();
const starts = new WeakMap<object, Map<string, number>>();
const cooldowns = new Map<string, number>();

export function commandStats(id: string) {
  const value = counts.get(id);

  return value
    ? { ...value, avg: Math.round((value.elapsed / Math.max(1, value.calls)) * 100) / 100, success: Math.round((value.ok * 100) / Math.max(1, value.calls)) }
    : undefined;
}
export function beginCommand(event: object, id: string) {
  if (runtimeScope.getStore()) { return true; }
  const rule = policies().commands.find(r => r.id === id);

  if (rule?.cooldown) {
    const key = JSON.stringify([id, event['Platform'], event['BotId'], event['UserId']]);
    const time = Date.now();
    const previous = cooldowns.get(key);

    if (previous !== undefined && previous + rule.cooldown > time) { return false; }
    if (cooldowns.size >= 10000) { cooldowns.delete(cooldowns.keys().next().value); }
    cooldowns.set(key, time);
  }
  const map = starts.get(event) ?? new Map();

  map.set(id, performance.now());
  starts.set(event, map);

  return true;
}
export function finishCommand(event: object, id: string, outcome: string) {
  if (runtimeScope.getStore()) { return; }
  const v = counts.get(id) ?? { calls: 0, ok: 0, denied: 0, elapsed: 0 };

  if (outcome === 'denied') { v.denied++; } else {
    v.calls++;
    if (outcome === 'completed') { v.ok++; }
    const started = starts.get(event)?.get(id);

    if (started !== undefined) { v.elapsed += performance.now() - started; }
  }
  if (counts.size >= 5000 && !counts.has(id)) { counts.delete(counts.keys().next().value); }
  counts.set(id, v);
}
export function aliasText(app: string, text: string, kind: string, trigger?: string) {
  if (!text || !app) { return text; }
  for (const rule of policies().commands) {
    if (!rule.alias || !(text === rule.alias || text.startsWith(rule.alias + ' '))) { continue; }
    const [owner, type, key] = JSON.parse(rule.id);

    if (owner === app && kind === type && (!trigger || trigger === key)) { return key + text.slice(rule.alias.length); }
  }

  return text;
}
import { withAppContext } from '../app-context.js';
export function matchedPath(node: any, event: object) {
  const match = node[Symbol.for('alemonjs.console.match')];

  return match && withAppContext(node.appName, () => match(event));
}
export function priorityRoutes<T>(nodes: T[], event: object) {
  const rules = policies().commands;

  if (!rules.some(r => r.priority) || nodes.length < 2) { return nodes; }
  const text = event['MessageText'] || '';

  function priority(node: any) {
    let score = 0;

    for (const rule of rules) {
      const [app, kind, key] = JSON.parse(rule.id);

      if (app !== node.appName) { continue; }
      const normalized = aliasText(app, text, kind, key);
      const match
        = kind === 'dsl'
          ? matchedPath(node, event) === key
          : kind === 'regular'
          ? node.regular?.toString() === key && matchesEventText(node.regular, text)
          : node[kind] === key && (kind === 'exact' ? normalized === key : normalized.startsWith(key));

      if (match) { score = rule.priority; }
    }

    return score;
  }

  return nodes
    .map(node => ({ node, score: priority(node) }))
    .sort((a, b) => b.score - a.score)
    .map(x => x.node);
}

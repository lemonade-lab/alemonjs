import { catalog } from './replies.js';
import { policies as permissions, setPolicy, validatePermission } from './permission.js';
import { policies, savePolicy } from './operations-policy.js';
import { commandStats } from './command-controls.js';
import { check } from './storage.js';
import { matchesEventText } from '../event-regexp.js';

export function commands(text = '') {
  check(typeof text === 'string' && text.length <= 512, '测试消息过长');
  const rules = policies().commands;
  const rows = catalog()
    .map(row => {
      const rule = rules.find(r => r.id === row.id);
      const [, kind, key] = JSON.parse(row.id);
      const pattern = kind === 'regular' ? key.match(/^\/(.*)\/([dgimsuvy]*)$/) : undefined;
      const matched
        = !!text
        && ((!!rule?.alias && (text === rule.alias || text.startsWith(rule.alias + ' ')))
          || (kind === 'regular'
            ? matchesEventText(pattern ? new RegExp(pattern[1], pattern[2]) : key, text)
            : kind === 'prefix'
            ? text.startsWith(key)
            : kind === 'dsl'
            ? [row.trigger, key].some(k => text === k || text.startsWith(k + ' '))
            : text === key));

      return {
        ...row,
        matched,
        alias: rule?.alias || '',
        priority: rule?.priority || 0,
        cooldown: rule?.cooldown || 0,
        permission: permissions()[row.id],
        stats: commandStats(row.id)
      };
    })
    .sort((a, b) => b.priority - a.priority);
  const used = new Map<string, Set<string>>();

  for (const r of rows) {
    for (const key of [r.trigger, r.alias].filter(Boolean)) {
      const ids = used.get(key) ?? new Set<string>();

      ids.add(r.id);
      used.set(key, ids);
    }
  }

  return rows.map(r => ({ ...r, conflict: [r.trigger, r.alias].some(k => used.get(k)?.size > 1) }));
}
export function editCommand(input) {
  const { id, alias, cooldown, priority, permission } = input;
  const entry = catalog().find(r => r.id === id);

  check(entry, '指令已卸载，请刷新', 409);
  check(typeof alias === 'string' && alias.length <= 80 && alias === alias.trim() && (!alias || entry.kind !== '正则'), '别名无效，正则指令不可直接改写');
  check(
    Number.isInteger(priority) && Math.abs(priority) <= 10000 && Number.isInteger(cooldown) && cooldown >= 0 && cooldown <= 86400000,
    '优先级或冷却时间无效'
  );
  const old = permissions()[id];
  const validated = validatePermission(permission);

  setPolicy(id, validated);
  try {
    savePolicy({ commands: [...policies().commands.filter(r => r.id !== id), { id, alias, cooldown, priority }] });
  } catch (e) {
    setPolicy(id, old ?? null);
    throw e;
  }
}
